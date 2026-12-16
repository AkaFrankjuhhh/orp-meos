const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { URLSearchParams } = require("node:url");
const { createHttpResponder, createJsonBodyReader, configureHttpServerSecurity, serveWhitelistedStatic, shouldRejectMutation, publicHttpError } = require("./modules/http-security");
const { portalIdentityForDiscordId, hasPortalIdentityDatabase, portalPersonDisplayName } = require("./modules/side-tasks-portal-identity");
const { createMeosApiRoutes } = require("./modules/meos-api-routes");
const { createMeosStore, getMeosStore, meosStoreConfigFromEnv } = require("./modules/meos-store");
const { createOrpStores, orpAccess } = require("./modules/meos-store-orp");
const { calculateWetboekPenalty } = require("./modules/meos-penalty-engine");
const { createMeosAuditStore } = require("./modules/meos-audit-store");

loadEnv();

const port = Number(process.env.OVERHEID_PORT || process.env.PORT || 3020);
const bindHost = String(process.env.ORP_BIND_HOST || process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";
const appBaseUrl = process.env.OVERHEID_APP_BASE_URL || `http://localhost:${port}`;
const { writeHeadSecure, sendJson, sendHtml } = createHttpResponder({ appBaseUrl });
const readMeosBody = createJsonBodyReader(Number(process.env.MEOS_MAX_BODY_BYTES || process.env.MAX_BODY_BYTES || 65536));

const roleRoutes = [
  {
    key: "defensie",
    label: "Defensie",
    roleId: process.env.DISCORD_DEFENSIE_ROLE_ID || "",
    targetUrl: process.env.OVERHEID_DEFENSIE_URL || process.env.DEFENSIE_APP_BASE_URL || "https://orpdefensie.nl"
  },
  {
    key: "politie",
    label: "Politie",
    roleId: process.env.DISCORD_POLITIE_ROLE_ID || "1423471185391255705",
    targetUrl: process.env.OVERHEID_POLITIE_URL || process.env.POLITIE_APP_BASE_URL || "https://orppolitie.nl"
  }
];
// MEOS negeert brede portal/env-rollen zoals DISCORD_POLITIE_MEOS_ROLE_ID en gebruikt alleen deze expliciete allowlist.
const meosRoleRoutes = [
  {
    key: "defensie",
    label: "Defensie MEOS",
    roleIds: ["1423468016099918024", "1425931664877551708"]
  },
  {
    key: "politie",
    label: "Politie MEOS",
    roleIds: ["1423471185391255705", "1425715749862772818"]
  }
];
const INTERNAL_COMPLAINT_RETURN_TO = "/forms/interne-klacht";
const internalComplaintHosts = new Set(["interne-klacht.orpoverheid.nl", "interne-klachten.orpoverheid.nl"]);
const oauthStateTtlMs = 10 * 60 * 1000;
const pendingOAuthStates = new Map();
const meosSessionCookieName = "orp_meos_session";
function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  const safeValue = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(minimum, Math.min(maximum, safeValue));
}

const meosSessionTtlMs = boundedNumber(process.env.MEOS_SESSION_MAX_AGE_SECONDS, 60 * 60, 5 * 60, 24 * 60 * 60) * 1000;
const meosAuthorizationRefreshMs = boundedNumber(process.env.MEOS_AUTHORIZATION_REFRESH_MS, 5 * 60 * 1000, 60 * 1000, 15 * 60 * 1000);
const meosAuthorizationMaxStaleMs = boundedNumber(process.env.MEOS_AUTHORIZATION_MAX_STALE_MS, 30 * 60 * 1000, meosAuthorizationRefreshMs, 2 * 60 * 60 * 1000);
const meosSessions = new Map();
const meosRateLimitHits = new Map();
const defaultMeosDeleteRoleIds = ["1426544463043362937"];
const wetboekApiCache = new Map();
const meosAuditStore = createMeosAuditStore();
const lspdSessions = new Map();
const lspdSessionCookie = "lspd_preview";
const lspdSessionTtlSeconds = 60 * 60;

function createLspdSession() {
  const lspdDemoStore = createMeosStore({
    dataSource: "demo",
    cacheTtlMs: 0,
    persistCaseData: false,
    maxProcessVerbals: 12,
    runtime: false
  });
  Object.assign(lspdDemoStore.source, {
    label: "LSPD public demo records",
    publicDemo: true
  });
  Object.assign(lspdDemoStore.store.source, {
    label: "LSPD public demo records",
    publicDemo: true
  });
  return {
    id: crypto.randomBytes(32).toString("hex"),
    demoStore: lspdDemoStore,
    publicDemo: true,
    csrfToken: crypto.randomBytes(32).toString("hex"),
    createdAt: new Date().toISOString(),
    authorizationCheckedAt: Date.now(),
    expiresAt: Date.now() + lspdSessionTtlSeconds * 1000,
    profile: {
      name: "Public preview",
      rank: "",
      serviceNumber: "",
      avatarUrl: "/assets/lspd-logo.png?v=20261005",
      organizationKey: "lspd",
      matchedOrganizations: ["lspd"],
      identityLinkedBy: "public_demo",
      permissions: {
        canViewEntries: true,
        canWriteEntries: true,
        canDeleteEntries: false,
        canViewAudit: false,
        canViewAllProcessVerbals: true,
        canViewDataHealth: true
      }
    }
  };
}

function expireLspdSessions() {
  const now = Date.now();
  for (const [id, session] of lspdSessions) {
    if (session.expiresAt <= now) lspdSessions.delete(id);
  }
}
setInterval(expireLspdSessions, 60000).unref();

function getLspdSession(req, res) {
  const id = parseCookies(req)[lspdSessionCookie];
  const current = lspdSessions.get(id);
  if (current?.expiresAt > Date.now()) return current;
  // Only the session endpoint can allocate an anonymous workspace.
  if (!res) return null;
  expireLspdSessions();
  if (lspdSessions.size >= 128 || !meosRateLimitAllows(req, "lspd-session", 20, 60000)) {
    throw meosRateLimitError("Please retry the preview later.");
  }
  const session = createLspdSession();
  lspdSessions.set(session.id, session);
  res.setHeader("Set-Cookie", hostAuthCookie(lspdSessionCookie, session.id, lspdSessionTtlSeconds, req));
  return session;
}

function loadEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

function parseCookies(req) {
  return Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        if (index === -1) return [part, ""];
        const key = part.slice(0, index);
        const value = part.slice(index + 1);
        try {
          return [key, decodeURIComponent(value)];
        } catch {
          return [key, value];
        }
      })
  );
}

function cleanupPendingOAuthStates() {
  const expiredBefore = Date.now() - oauthStateTtlMs;
  for (const [state, value] of pendingOAuthStates) {
    if (!value?.createdAt || value.createdAt < expiredBefore) pendingOAuthStates.delete(state);
  }
}

function rememberOAuthState(state, data) {
  cleanupPendingOAuthStates();
  pendingOAuthStates.set(state, {
    ...data,
    createdAt: Date.now()
  });
}

function takeOAuthState(state) {
  cleanupPendingOAuthStates();
  if (!state) return null;
  const value = pendingOAuthStates.get(state);
  if (value) pendingOAuthStates.delete(state);
  return value || null;
}

function getOAuthState(state) {
  cleanupPendingOAuthStates();
  return state ? pendingOAuthStates.get(state) || null : null;
}

function timingSafeTextEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""));
  const rightBuffer = Buffer.from(String(right || ""));
  return leftBuffer.length > 0
    && leftBuffer.length === rightBuffer.length
    && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function cleanupMeosSessions() {
  const now = Date.now();
  for (const [sessionId, session] of meosSessions) {
    if (!session?.expiresAt || session.expiresAt <= now ||
        now - (session.lastActivity || Date.parse(session.createdAt)) >= 30 * 60 * 1000) meosSessions.delete(sessionId);
  }
}

function rememberMeosSession(profile) {
  cleanupMeosSessions();
  const sessionId = crypto.randomBytes(32).toString("hex");
  meosSessions.set(sessionId, {
    id: sessionId,
    csrfToken: crypto.randomBytes(32).toString("hex"),
    profile,
    createdAt: new Date().toISOString(),
    authorizationCheckedAt: Date.now(),
    expiresAt: Date.now() + meosSessionTtlMs
  });
  return sessionId;
}

function getMeosSession(req, res) {
  if (isLspdPublicDemoRequest(req)) return getLspdSession(req, res);
  cleanupMeosSessions();
  const cookies = parseCookies(req);
  const sessionId = String(cookies[meosSessionCookieName] || "").trim();
  if (!sessionId) return null;
  const session = meosSessions.get(sessionId);
  if (!session || session.expiresAt <= Date.now()) {
    meosSessions.delete(sessionId);
    return null;
  }
  if (!req.headers?.["x-meos-background"]) session.lastActivity = Date.now();
  return session;
}

function meosLoginUrlForRequest(req) {
  try {
    const url = new URL(req.url, requestBaseUrl(req));
    return `/api/meos/login?returnTo=${encodeURIComponent(safeMeosReturnTo(url.pathname))}`;
  } catch {
    return "/api/meos/login?returnTo=%2Fdashboard";
  }
}

function requireMeosApiSession(req, res) {
  const session = getMeosSession(req);
  if (session) return session;
  sendJson(res, 401, {
    authenticated: false,
    error: "MEOS login vereist.",
    loginUrl: meosLoginUrlForRequest(req)
  });
  return null;
}

function meosClientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "")
    .split(",")[0]
    .trim();
}

function meosRateLimitIdentity(session) {
  const profile = session?.profile || {};
  return String(profile.discordId || profile.portalPersonId || profile.discordUsername || "").trim();
}

function meosRateLimitAllows(req, scope, limit, windowMs, identity = "") {
  const now = Date.now();
  if (meosRateLimitHits.size > 5000) {
    for (const [storedKey, timestamps] of meosRateLimitHits) {
      if (!timestamps.some((timestamp) => now - timestamp < windowMs)) meosRateLimitHits.delete(storedKey);
    }
  }
  const actor = String(identity || "").trim();
  const key = `${scope}:${actor || meosClientIp(req) || "unknown"}`;
  const recent = (meosRateLimitHits.get(key) || []).filter((timestamp) => now - timestamp < windowMs);
  if (recent.length >= limit) {
    meosRateLimitHits.set(key, recent);
    return false;
  }
  recent.push(now);
  meosRateLimitHits.set(key, recent);
  return true;
}

function meosRateLimitError(message) {
  const error = new Error(message);
  error.status = 429;
  return error;
}

function meosCsrfHeader(req) {
  return String(req.headers["x-meos-csrf"] || req.headers["x-csrf-token"] || "").trim();
}

function safeTokenEquals(left, right) {
  const leftText = String(left || "");
  const rightText = String(right || "");
  if (!leftText || !rightText) return false;
  const leftBuffer = Buffer.from(leftText);
  const rightBuffer = Buffer.from(rightText);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function requireMeosCsrf(req, session) {
  if (safeTokenEquals(session?.csrfToken, meosCsrfHeader(req))) return;
  const error = new Error("Ongeldige MEOS beveiligingstoken. Herlaad de pagina en probeer opnieuw.");
  error.status = 403;
  throw error;
}

async function appendMeosAudit(req, session, action, details = {}) {
  if (session?.publicDemo) return null;
  const register = orpAccess(forwardedHost(req), session) !== "none";
  if (register) {
    // Keep the action and actor, never the register query, person ID or name.
    details = { source: "orp", status: details.status, field: details.field };
  }
  const entry = {
    at: new Date().toISOString(),
    action,
    method: req.method,
    path: register ? req.url.split("?")[0].replace(/\/people\/[^/]+/, "/people/:id") : req.url,
    host: forwardedHost(req),
    ip: meosClientIp(req),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 240),
    actor: {
      name: session?.profile?.name || "",
      rank: session?.profile?.rank || "",
      serviceNumber: session?.profile?.serviceNumber || "",
      discordId: session?.profile?.discordId || "",
      discordUsername: session?.profile?.discordUsername || "",
      organizationKey: session?.profile?.organizationKey || "",
      portalPersonId: session?.profile?.portalPersonId || ""
    },
    details
  };
  await meosAuditStore.append(entry);
}

async function readMeosAuditLog(options = {}) {
  return meosAuditStore.list(options);
}

function deleteMeosSession(req) {
  const cookies = parseCookies(req);
  if (isLspdPublicDemoRequest(req)) {
    lspdSessions.delete(cookies[lspdSessionCookie]);
    return;
  }
  const sessionId = String(cookies[meosSessionCookieName] || "").trim();
  if (sessionId) meosSessions.delete(sessionId);
}

function forwardedHost(req) {
  return String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "")
    .split(",")[0]
    .split(":")[0]
    .trim()
    .toLowerCase();
}

function isLspdMdtHost(req) {
  return forwardedHost(req) === "meos2.orpoverheid.nl";
}

function lspdPublicDemoEnabled() {
  const value = String(process.env.LSPD_MDT_PUBLIC_DEMO || "true").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(value);
}

function isLspdPublicDemoRequest(req) {
  return isLspdMdtHost(req) && lspdPublicDemoEnabled();
}

const selectOrpStore = createOrpStores();
function meosStoreForRequest(req, session, action) {
  if (isLspdPublicDemoRequest(req)) return session.demoStore;
  return selectOrpStore(forwardedHost(req), session, action) || getMeosStore();
}

function isMeosHost(req) {
  const host = forwardedHost(req);
  return isLspdMdtHost(req) || host === "meos.orpoverheid.nl" || host === "meos.orpdefensie.nl" || host === "meos.orppolitie.nl";
}

function isMeosPageRoute(pathname) {
  const firstSegment = String(pathname || "").split("/").filter(Boolean)[0]?.toLowerCase() || "";
  return ["dashboard", "personen", "voertuigen", "arrestatiebevelen", "proces-verbaal", "procesverbaal", "pv", "aangifte", "auditlog", "audit", "databron", "at"].includes(firstSegment);
}

// This UI uses external modules and stylesheets, and all API requests go to this host.
function writeMeosAssetHeaders(res, status, headers = {}) {
  if (!headers["Content-Type"]?.startsWith("text/html")) return writeHeadSecure(res, status, headers);
  writeHeadSecure(res, status, {
    ...headers,
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": [
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
      "img-src 'self' data: https://cdn.discordapp.com https://*.discordapp.com",
      "connect-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"
    ].join("; ")
  });
}

function serveMeosStatic(req, res, url) {
  const lspdMdt = isLspdMdtHost(req);
  const meosStaticPaths = new Set(["/", "/meos", "/meos.html", "/meos.css", "/meos.js", "/lspd.html", "/lspd.css"]);
  const isMeosAsset = url.pathname.startsWith("/assets/");
  const isMeosFeatureScript = /^\/(?:meos|lspd)\/(?:[^/]+|pages\/[^/]+)\.js$/.test(url.pathname);
  const isMeosPage = isMeosPageRoute(url.pathname);
  const isMeosShell = ["/", "/meos", "/meos.html"].includes(url.pathname) || isMeosPage;
  if (isMeosHost(req)) {
    if (!meosStaticPaths.has(url.pathname) && !isMeosAsset && !isMeosFeatureScript && !isMeosPage) return false;
    if (isMeosShell && !isLspdPublicDemoRequest(req) && !getMeosSession(req)) {
      writeHeadSecure(res, 302, {
        Location: `/api/meos/login?returnTo=${encodeURIComponent(safeMeosReturnTo(url.pathname))}`
      });
      res.end();
      return true;
    }
  } else if (!["/meos", "/meos.html", "/meos.css", "/meos.js", "/lspd.html", "/lspd.css"].includes(url.pathname) && !isMeosFeatureScript) {
    return false;
  }
  const requested = url.pathname === "/" || url.pathname === "/meos" || url.pathname === "/meos.html" || isMeosPage
    ? (lspdMdt ? "/lspd.html" : "/meos.html")
    : url.pathname;
  const publicRootFiles = new Set(["meos.html", "meos.css", "meos.js", "lspd.html", "lspd.css"]);
  serveWhitelistedStatic({
    root: __dirname,
    requested,
    res,
    writeHeadSecure: writeMeosAssetHeaders,
    publicRootFiles,
    versioned: url.searchParams.has("v"),
    isAllowedFeatureScript: (relativePath) => /^(?:meos|lspd)\/(?:[^/]+|pages\/[^/]+)\.js$/.test(relativePath)
  });
  return true;
}

function cookieDomainSuffix(req) {
  const host = forwardedHost(req);
  if (host === "orpoverheid.nl" || host.endsWith(".orpoverheid.nl")) return "; Domain=.orpoverheid.nl";
  return "";
}

function secureCookieSuffix(req) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || String(appBaseUrl || "").startsWith("https://") ? "; Secure" : "";
}

function authCookie(name, value, maxAgeSeconds = 600, req = null) {
  return `${name}=${encodeURIComponent(String(value || ""))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${cookieDomainSuffix(req)}${secureCookieSuffix(req)}`;
}

function hostAuthCookie(name, value, maxAgeSeconds = 600, req = null) {
  return `${name}=${encodeURIComponent(String(value || ""))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secureCookieSuffix(req)}`;
}

function clearCookie(name, req = null) {
  return `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${cookieDomainSuffix(req)}${secureCookieSuffix(req)}`;
}

function clearHostCookie(name, req = null) {
  return `${name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookieSuffix(req)}`;
}

function clearOverheidCookies(names, req = null) {
  return names.flatMap((name) => [clearHostCookie(name, req), clearCookie(name, req)]);
}

function meosSessionCookie(sessionId, req = null) {
  return hostAuthCookie(meosSessionCookieName, sessionId, Math.floor(meosSessionTtlMs / 1000), req);
}

function meosErrorResponseHeaders(req, error) {
  return Number(error?.status || 0) === 401
    ? { "Set-Cookie": clearMeosSessionCookie(req) }
    : {};
}

function clearMeosSessionCookie(req = null) {
  if (req && isLspdPublicDemoRequest(req)) return [clearHostCookie(lspdSessionCookie, req)];
  return [clearHostCookie(meosSessionCookieName, req), clearCookie(meosSessionCookieName, req)];
}

function choiceCookie(routes, req = null) {
  return authCookie("orp_overheid_choices", routes.map((route) => route.key).join(","), 120, req);
}

function returnToCookie(returnTo, req = null) {
  return authCookie("orp_overheid_return_to", safeReturnTo(returnTo), 120, req);
}

function safeReturnTo(value) {
  const path = String(value || "/").trim();
  if (!path.startsWith("/") || path.startsWith("//")) return "/";
  return path;
}

function choicesFromCookie(req) {
  const cookies = parseCookies(req);
  const keys = new Set(String(cookies.orp_overheid_choices || "").split(",").map((key) => key.trim()).filter(Boolean));
  if (!keys.size) return [];
  return roleRoutes.filter((route) => keys.has(route.key));
}

function returnToFromRequest(req, url) {
  const host = forwardedHost(req);
  if (internalComplaintHosts.has(host)) return INTERNAL_COMPLAINT_RETURN_TO;
  if (["/interne-klacht", "/interne-klachten"].includes(url.pathname)) return INTERNAL_COMPLAINT_RETURN_TO;
  return safeReturnTo(url.searchParams.get("returnTo") || "/");
}

function returnToFromCookie(req, fallback = "/") {
  const cookies = parseCookies(req);
  return safeReturnTo(cookies.orp_overheid_return_to || fallback);
}

function requestBaseUrl(req) {
  if (process.env.OVERHEID_APP_BASE_URL) return process.env.OVERHEID_APP_BASE_URL.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`).split(",")[0].trim();
  return `${proto}://${host}`.replace(/\/+$/, "");
}

function callbackUrl(req) {
  return `${requestBaseUrl(req)}/auth/discord/callback`;
}

function meosAppBaseUrl(req) {
  if (isLspdMdtHost(req)) {
    const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`).split(",")[0].trim();
    return `${proto}://${host}`.replace(/\/+$/, "");
  }
  if (process.env.MEOS_APP_BASE_URL) return process.env.MEOS_APP_BASE_URL.replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`).split(",")[0].trim();
  return `${proto}://${host}`.replace(/\/+$/, "");
}

function meosCallbackUrl(req) {
  const configured = String(process.env.MEOS_DISCORD_REDIRECT_URI || "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  return `${meosAppBaseUrl(req)}/auth/discord/callback`;
}

function safeMeosReturnTo(value) {
  const returnTo = safeReturnTo(value || "/dashboard");
  if (returnTo === "/" || returnTo === "/meos" || returnTo === "/meos.html") return "/dashboard";
  return isMeosPageRoute(returnTo) ? returnTo : "/dashboard";
}

function meosHomeUrl(req, returnTo = "/dashboard") {
  return `${meosAppBaseUrl(req)}${safeMeosReturnTo(returnTo)}`;
}

function discordConfigured() {
  return Boolean(
    process.env.DISCORD_CLIENT_ID &&
      process.env.DISCORD_CLIENT_SECRET &&
      process.env.DISCORD_GUILD_ID &&
      (roleRoutes.some((route) => route.roleId) || meosRoleRoutes.some((route) => route.roleIds?.length))
  );
}

function normalizeDiscordId(value) {
  return String(value || "").replace(/^discord:/i, "").trim();
}

function envIdList(...keys) {
  return keys.flatMap((key) => String(process.env[key] || "").split(/[,\s]+/))
    .map(normalizeDiscordId)
    .filter(Boolean);
}

function devOverrideIds() {
  return new Set(String(process.env.DEV_OVERRIDE_DISCORD_IDS || "").split(/[,\s]+/).map(normalizeDiscordId).filter(Boolean));
}

function isDevOverride(userId) {
  return devOverrideIds().has(normalizeDiscordId(userId));
}

function routeRoleIds(route) {
  return Array.isArray(route.roleIds) ? route.roleIds : [route.roleId].filter(Boolean);
}

function matchingRoutesForRoles(routes, roles, userId) {
  return routes.filter((route) => routeRoleIds(route).some((roleId) => roles.has(roleId) || isDevOverride(userId)));
}

function meosOrganizationPriority(matches = []) {
  const seen = new Set();
  return matches
    .map((route) => String(route?.key || "").trim().toLowerCase())
    .filter((key) => {
      if (!["defensie", "politie"].includes(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function configuredMeosDeleteRoleIds(organizationKey = "") {
  const common = [
    ...defaultMeosDeleteRoleIds,
    ...envIdList("MEOS_DELETE_ROLE_IDS")
  ];
  const key = String(organizationKey || "").trim().toLowerCase();
  if (key === "defensie") {
    return [
      ...common,
      ...envIdList("MEOS_DEFENSIE_DELETE_ROLE_IDS", "DISCORD_KADER_ROLE_ID", "DISCORD_OVJ_ROLE_ID")
    ];
  }
  if (key === "politie") {
    return [
      ...common,
      ...envIdList("MEOS_POLITIE_DELETE_ROLE_IDS", "DISCORD_POLITIE_KORPSLEIDING_ROLE_ID", "DISCORD_POLITIE_OVJ_ROLE_ID")
    ];
  }
  return common;
}

function configuredMeosHealthRoleIds(organizationKey = "") {
  const common = envIdList("MEOS_HEALTH_ROLE_IDS");
  const key = String(organizationKey || "").trim().toLowerCase();
  if (key === "defensie") {
    return [
      ...common,
      ...envIdList("MEOS_DEFENSIE_HEALTH_ROLE_IDS", "DISCORD_KADER_ROLE_ID")
    ];
  }
  if (key === "politie") {
    return [
      ...common,
      ...envIdList("MEOS_POLITIE_HEALTH_ROLE_IDS", "DISCORD_POLITIE_KORPSLEIDING_ROLE_ID")
    ];
  }
  return common;
}

function meosPermissionsForMember(roles, organizations = [], userId = "") {
  const memberRoles = roles instanceof Set ? roles : new Set(roles || []);
  const organizationKeys = organizations.length ? organizations : ["overheid"];
  const deleteRoleIds = new Set(organizationKeys.flatMap((key) => configuredMeosDeleteRoleIds(key)));
  const healthRoleIds = new Set(organizationKeys.flatMap((key) => configuredMeosHealthRoleIds(key)));
  const canDeleteEntries = isDevOverride(userId) || [...deleteRoleIds].some((roleId) => memberRoles.has(roleId));
  const canViewDataHealth = isDevOverride(userId) || [...healthRoleIds].some((roleId) => memberRoles.has(roleId));
  return {
    canViewEntries: true,
    canWriteEntries: true,
    canDeleteEntries,
    canViewAudit: canDeleteEntries,
    canViewAllProcessVerbals: canDeleteEntries,
    canViewDataHealth
  };
}

function discordAvatarUrl(user) {
  if (!user?.id || !user?.avatar) return "/assets/meos-logo.png?v=20260818-site-logo";
  const extension = String(user.avatar).startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${extension}?size=128`;
}

function serviceNumberFromNickname(nickname) {
  const match = String(nickname || "").match(/^\[([^\]\s]+)(?:\s+[^\]]+)?\]/);
  return match ? match[1] : "";
}

function meosFallbackProfile(user = null) {
  return {
    name: user?.global_name || user?.username || "MEOS",
    rank: "",
    serviceNumber: "",
    avatarUrl: discordAvatarUrl(user || {}),
    discordId: normalizeDiscordId(user?.id || ""),
    discordUsername: user?.username || "",
    organizationKey: "overheid",
    permissions: {
      canViewEntries: false,
      canWriteEntries: false,
      canDeleteEntries: false,
      canViewAudit: false,
      canViewAllProcessVerbals: false,
      canViewDataHealth: false
    }
  };
}

function allowMeosDemoProfileFallback() {
  const requiresPortalIdentity = String(process.env.MEOS_REQUIRE_PORTAL_IDENTITY || "true").toLowerCase() !== "false";
  return !requiresPortalIdentity
    && !hasPortalIdentityDatabase()
    && String(process.env.NODE_ENV || "development").toLowerCase() !== "production";
}

async function meosProfileForDiscordUser(user, matches = [], member = {}) {
  const organizationPriority = meosOrganizationPriority(matches);
  const identity = await portalIdentityForDiscordId(user?.id, {
    organizationPriority,
    discordUser: user,
    guildMember: member,
    allowProfileHints: false,
    linkMissingDiscordId: false
  });
  if (!identity && !allowMeosDemoProfileFallback()) return null;
  const person = identity?.person || {};
  const fallback = meosFallbackProfile(user);
  const portalName = portalPersonDisplayName(person, {
    fallbackNickname: member?.nick || identity?.nickname || ""
  });
  return {
    name: String(portalName || fallback.name).trim(),
    rank: String(person.rank || fallback.rank || "").trim(),
    serviceNumber: String(person.service_number || person.previous_service_number || serviceNumberFromNickname(identity?.nickname) || fallback.serviceNumber).trim(),
    avatarUrl: discordAvatarUrl(user),
    discordId: normalizeDiscordId(user?.id || ""),
    discordUsername: user?.username || "",
    organizationKey: identity?.organizationKey || organizationPriority[0] || "overheid",
    matchedOrganizations: organizationPriority,
    portalPersonId: String(person.id || "").trim(),
    identityLinkedBy: String(identity?.linkedBy || (identity ? "discord_id" : "fallback")).trim(),
    portalNickname: String(identity?.nickname || "").trim()
  };
}

async function discordFetch(url, options = {}) {
  const response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10000) });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { message: text || `Discord API fout ${response.status}` };
  }
  if (!response.ok) {
    const error = new Error(body?.message || body?.error_description || `Discord API fout ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function exchangeCode(code, redirectUri) {
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    client_secret: process.env.DISCORD_CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri
  });
  return discordFetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params
  });
}

async function getDiscordUser(accessToken) {
  return discordFetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
}

async function getGuildMember(accessToken) {
  return discordFetch(`https://discord.com/api/users/@me/guilds/${process.env.DISCORD_GUILD_ID}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
}

async function getGuildMemberAsBot(discordId) {
  const botToken = String(process.env.MEOS_DISCORD_BOT_TOKEN || "").trim();
  if (!botToken) {
    const error = new Error("MEOS_DISCORD_BOT_TOKEN ontbreekt; Discord-rollen kunnen niet opnieuw worden gecontroleerd.");
    error.status = 503;
    throw error;
  }
  return discordFetch(`https://discord.com/api/guilds/${process.env.DISCORD_GUILD_ID}/members/${encodeURIComponent(discordId)}`, {
    headers: { Authorization: `Bot ${botToken}` }
  });
}

function requireCurrentMeosSession(session) {
  // A concurrent logout, revocation or expiry must also win against a delayed role refresh.
  if (meosSessions.get(session.id) !== session || session.expiresAt <= Date.now()) {
    throw Object.assign(new Error("Je MEOS-sessie is verlopen."), { status: 401 });
  }
}

async function refreshMeosSessionAuthorization(session, options = {}) {
  if (session?.publicDemo) return session;
  if (!session?.profile?.discordId) {
    const error = new Error("MEOS sessie heeft geen gekoppeld Discord-account.");
    error.status = 401;
    throw error;
  }
  const now = Date.now();
  const lastCheckedAt = Number(session.authorizationCheckedAt || 0);
  if (!options.force && now - lastCheckedAt < meosAuthorizationRefreshMs) return session;

  try {
    const member = await getGuildMemberAsBot(session.profile.discordId);
    const roles = new Set(member?.roles || []);
    const matches = matchingRoutesForRoles(meosRoleRoutes, roles, session.profile.discordId);
    if (!matches.length) {
      const error = new Error("Je hebt geen geldige MEOS-rol meer op Discord.");
      error.status = 401;
      throw error;
    }
    const organizationPriority = meosOrganizationPriority(matches);
    const identity = await portalIdentityForDiscordId(session.profile.discordId, {
      organizationPriority,
      allowProfileHints: false,
      linkMissingDiscordId: false
    });
    if (!identity?.person) {
      const error = new Error("Je gekoppelde personeelsprofiel is niet meer actief.");
      error.status = 401;
      throw error;
    }
    requireCurrentMeosSession(session);
    const person = identity.person;
    session.profile = {
      ...session.profile,
      name: portalPersonDisplayName(person, { fallbackNickname: identity.nickname || "" }),
      rank: String(person.rank || "").trim(),
      serviceNumber: String(person.service_number || person.previous_service_number || "").trim(),
      organizationKey: identity.organizationKey || organizationPriority[0] || "overheid",
      matchedOrganizations: organizationPriority,
      portalPersonId: String(person.id || "").trim(),
      identityLinkedBy: "discord_id",
      portalNickname: String(identity.nickname || "").trim(),
      permissions: meosPermissionsForMember(roles, organizationPriority, session.profile.discordId)
    };
    session.authorizationCheckedAt = now;
    return session;
  } catch (error) {
    if (error.status === 404 || (error.status === 401 && !String(error.message || "").includes("BOT_TOKEN"))) {
      meosSessions.delete(session.id);
      const revoked = new Error(error.message || "Je MEOS toegang is ingetrokken.");
      revoked.status = 401;
      throw revoked;
    }
    requireCurrentMeosSession(session);
    if (Date.now() - lastCheckedAt >= meosAuthorizationMaxStaleMs) {
      const stale = new Error("MEOS kon je Discord-rollen niet veilig opnieuw controleren. Probeer later opnieuw in te loggen.");
      stale.status = 503;
      throw stale;
    }
    return session;
  }
}

function targetLoginUrl(route, returnTo = "/") {
  const target = String(route.targetUrl || "").replace(/\/+$/, "");
  return `${target}/api/auth/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

function shouldOpenReturnToDirectly(returnTo) {
  return safeReturnTo(returnTo) === INTERNAL_COMPLAINT_RETURN_TO;
}

function targetPortalUrl(route, returnTo = "/") {
  if (!shouldOpenReturnToDirectly(returnTo)) return targetLoginUrl(route, returnTo);
  const target = String(route.targetUrl || "").replace(/\/+$/, "");
  return `${target}${safeReturnTo(returnTo)}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page({ title, subtitle, body, error = "" }) {
  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} | ORP Overheid</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, Segoe UI, system-ui, sans-serif; background: #08111f; color: #f8fbff; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background-image: linear-gradient(90deg, rgba(3, 8, 14, .26), rgba(3, 8, 14, .04) 34%, rgba(3, 8, 14, .18) 65%, rgba(3, 8, 14, .30)), radial-gradient(circle at 50% 50%, rgba(8, 17, 31, .18), rgba(3, 7, 12, .46) 55%, rgba(3, 7, 12, .72)), url("/assets/orp-overheid-background.png?v=20260614-modern-login"); background-position: center; background-size: cover; background-repeat: no-repeat; background-attachment: fixed; }
    main { width: min(680px, calc(100vw - 32px)); padding: 34px; border: 1px solid rgba(135, 171, 219, .32); border-radius: 18px; background: rgba(10, 20, 35, .82); box-shadow: 0 28px 90px rgba(0,0,0,.48); backdrop-filter: blur(14px); }
    .eyebrow { margin: 0 0 12px; color: #93b7e5; font-weight: 800; text-transform: uppercase; font-size: 12px; letter-spacing: .04em; }
    h1 { margin: 0; font-size: clamp(34px, 6vw, 58px); line-height: 1; }
    p { color: #c8d7ec; line-height: 1.55; }
    .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 26px; }
    a, button { appearance: none; border: 0; border-radius: 12px; padding: 14px 18px; background: #ff8a00; color: #fff; font-weight: 900; text-decoration: none; cursor: pointer; font: inherit; }
    a.secondary { background: #15243b; border: 1px solid rgba(149, 180, 222, .34); }
    .error { margin-top: 22px; padding: 14px 16px; border-radius: 12px; background: rgba(255, 79, 79, .12); border: 1px solid rgba(255, 79, 79, .42); color: #ffdada; font-weight: 800; }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">ORP Overheid</p>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(subtitle)}</p>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    ${body}
  </main>
</body>
</html>`;
}

function loginPage(error = "") {
  return page({
    title: "Aanmelden",
    subtitle: "Log in met Discord. Daarna sturen wij je automatisch door naar het portaal van jouw organisatie.",
    error,
    body: '<div class="actions"><a href="/api/auth/login">Aanmelden met Discord</a></div>'
  });
}

function choicePage(routes, returnTo = "/") {
  return page({
    title: "Kies organisatie",
    subtitle: "Je hebt toegang tot meerdere organisaties. Kies welk portaal je wilt openen.",
    body: `<div class="actions">${routes.map((route) => `<a href="${escapeHtml(targetPortalUrl(route, returnTo))}">${escapeHtml(route.label)} openen</a>`).join("")}</div>`
  });
}

function meosPathParam(pathname, prefix) {
  const raw = String(pathname || "").slice(prefix.length).replace(/^\/+/, "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function meosNestedPathParam(pathname, prefix, suffix) {
  const text = String(pathname || "");
  if (!text.startsWith(prefix) || !text.endsWith(suffix)) return "";
  const raw = text.slice(prefix.length, text.length - suffix.length).replace(/^\/+|\/+$/g, "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function meosEntryPathParams(pathname, collection) {
  const prefix = "/api/meos/people/";
  const marker = `/${collection}/`;
  const text = String(pathname || "");
  if (!text.startsWith(prefix)) return { person: "", entryId: "" };
  const rest = text.slice(prefix.length);
  const index = rest.indexOf(marker);
  if (index === -1) return { person: "", entryId: "" };
  const rawPerson = rest.slice(0, index);
  const rawEntryId = rest.slice(index + marker.length);
  try {
    return {
      person: decodeURIComponent(rawPerson),
      entryId: decodeURIComponent(rawEntryId)
    };
  } catch {
    return { person: rawPerson, entryId: rawEntryId };
  }
}

function meosTodayDate() {
  const date = new Date();
  const months = ["jan.", "feb.", "mrt.", "apr.", "mei", "jun.", "jul.", "aug.", "sep.", "okt.", "nov.", "dec."];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

function meosText(value, field, options = {}) {
  const max = Number(options.max || 500);
  const required = Boolean(options.required);
  const fallback = options.fallback || "";
  const raw = String(value ?? "").trim();
  const text = (raw || String(fallback || "").trim()).replace(/\r\n/g, "\n");
  if (required && !text) {
    const error = new Error(`${field} is verplicht.`);
    error.status = 400;
    throw error;
  }
  if (text.length > max) {
    const error = new Error(`${field} mag maximaal ${max} tekens bevatten.`);
    error.status = 400;
    throw error;
  }
  return text;
}

function meosActorName(session) {
  return String(session?.profile?.name || session?.profile?.discordUsername || "MEOS").trim() || "MEOS";
}

function meosActorKey(session) {
  const profile = session?.profile || {};
  const discordId = String(profile.discordId || "").trim();
  if (discordId) return `discord:${discordId}`;
  const portalPersonId = String(profile.portalPersonId || "").trim();
  if (portalPersonId) return `portal:${portalPersonId}`;
  const serviceNumber = String(profile.serviceNumber || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (serviceNumber) return `service:${serviceNumber}`;
  return `name:${meosActorName(session).toLowerCase().replace(/[^a-z0-9]+/g, "")}`;
}

function meosCreatedBy(session) {
  return {
    name: meosActorName(session),
    rank: session?.profile?.rank || "",
    serviceNumber: session?.profile?.serviceNumber || "",
    discordId: session?.profile?.discordId || "",
    organizationKey: session?.profile?.organizationKey || "",
    portalPersonId: session?.profile?.portalPersonId || "",
    actorKey: meosActorKey(session)
  };
}

function meosProcessVerbalAccessFromSession(session) {
  return {
    actorKey: meosActorKey(session),
    includeAll: Boolean(session?.profile?.permissions?.canViewAllProcessVerbals || session?.profile?.permissions?.canDeleteEntries)
  };
}

function meosHasPermission(session, permission) {
  return Boolean(session?.profile?.permissions?.[permission]);
}

function requireMeosPermission(session, permission, message) {
  if (meosHasPermission(session, permission)) return;
  const error = new Error(message || "Je hebt geen MEOS rechten voor deze actie.");
  error.status = 403;
  throw error;
}

function meosArticleSelectionsFromBody(body = {}) {
  const selections = Array.isArray(body.articleSelections) ? body.articleSelections : [];
  return selections.slice(0, 20).map((selection) => ({
    articleId: meosText(selection?.articleId || selection?.id, "Wetboek artikel", { max: 40 }),
    tableIndex: meosText(selection?.tableIndex, "Wetboek tabel", { max: 20 }),
    rowIndex: meosText(selection?.rowIndex, "Wetboek strafregel", { max: 20 }),
    officialInDuty: Boolean(selection?.officialInDuty),
    attempted: Boolean(selection?.attempted)
  })).filter((selection) => selection.articleId);
}

async function meosRecordFromBody(body = {}, session = null) {
  const requestedSelections = meosArticleSelectionsFromBody(body);
  let officialPenalty = null;
  if (requestedSelections.length) {
    const wetboek = await fetchWetboekApiJson("/api/meos/v1/articles");
    officialPenalty = calculateWetboekPenalty(wetboek, requestedSelections);
  } else if (String(body.source || "").trim().toLowerCase() === "wetboek" || Array.isArray(body.articleIds) && body.articleIds.length) {
    const error = new Error("Een Wetboek-strafblad moet minimaal één geldige strafregel bevatten.");
    error.status = 400;
    throw error;
  }
  return {
    date: meosText(body.date, "Datum", { max: 40, fallback: meosTodayDate() }),
    sanction: meosText(body.sanction, "Sanctie", { max: 80, required: true }),
    verbalist: meosActorName(session),
    note: meosText(body.note, "Notitie", { max: 2000, required: true }),
    source: officialPenalty ? "wetboek" : meosText(body.source, "Bron", { max: 80 }),
    articleIds: officialPenalty?.articleIds || [],
    articleSelections: officialPenalty?.selections || [],
    calculatedTotals: officialPenalty?.totals || null,
    wetboekRevision: officialPenalty?.revision || null,
    wetboekUpdatedAt: officialPenalty?.updatedAt || null,
    createdBy: meosCreatedBy(session)
  };
}

function meosNoteFromBody(body = {}, session = null) {
  return {
    date: meosText(body.date, "Datum", { max: 40, fallback: meosTodayDate() }),
    author: meosActorName(session),
    note: meosText(body.note, "Notitie", { max: 2000, required: true }),
    createdBy: meosCreatedBy(session)
  };
}

function meosFineFromBody(body = {}, session = null, officialRecord = null) {
  const officialFine = Number(officialRecord?.calculatedTotals?.fine || 0);
  if (officialRecord && officialFine <= 0) {
    const error = new Error("De geselecteerde Wetboek-regels bevatten geen boetebedrag.");
    error.status = 400;
    throw error;
  }
  return {
    fine: officialRecord
      ? `Wetboek ${officialRecord.articleIds.join(", ")}`
      : meosText(body.fine || body.title, "Boete", { max: 160, required: true }),
    amount: officialRecord
      ? `EUR ${officialFine}`
      : meosText(body.amount, "Bedrag", { max: 80, required: true }),
    writtenAt: meosText(body.writtenAt || body.date, "Uitgeschreven op", { max: 40, fallback: meosTodayDate() }),
    writtenBy: meosActorName(session),
    articleIds: officialRecord?.articleIds || (Array.isArray(body.articleIds) ? body.articleIds.map((value) => meosText(value, "Wetboek artikel", { max: 40 })).filter(Boolean).slice(0, 20) : []),
    wetboekRevision: officialRecord?.wetboekRevision || null,
    createdBy: meosCreatedBy(session)
  };
}

function meosShouldCreateFine(body = {}) {
  return body.createFine === true || String(body.createFine || "").toLowerCase() === "true";
}

function wetboekApiBaseUrl() {
  const configured = String(process.env.MEOS_WETBOEK_API_BASE_URL || "https://wetboek.orpoverheid.nl").trim();
  const baseUrl = new URL(configured || "https://wetboek.orpoverheid.nl");
  if (!["https:", "http:"].includes(baseUrl.protocol)) {
    const error = new Error("MEOS Wetboek API URL moet http of https zijn.");
    error.status = 500;
    throw error;
  }
  return baseUrl.toString().replace(/\/+$/, "");
}

function wetboekApiHeaders() {
  const apiKey = String(process.env.MEOS_WETBOEK_API_KEY || process.env.WETBOEK_MEOS_API_KEY || "").trim();
  return {
    Accept: "application/json",
    ...(apiKey ? { "X-Wetboek-Api-Key": apiKey } : {})
  };
}

async function fetchWetboekApiJson(apiPath) {
  const pathValue = String(apiPath || "/api/meos/articles");
  const cacheTtlMs = Math.max(0, Number(process.env.MEOS_WETBOEK_CACHE_TTL_MS || 5 * 60 * 1000));
  const timeoutMs = Math.max(1000, Number(process.env.MEOS_WETBOEK_TIMEOUT_MS || 8000));
  const cacheKey = pathValue;
  const now = Date.now();
  const cached = wetboekApiCache.get(cacheKey);
  if (cached && cacheTtlMs > 0 && now - cached.cachedAt < cacheTtlMs) return cached.payload;

  const targetUrl = new URL(pathValue, `${wetboekApiBaseUrl()}/`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      headers: wetboekApiHeaders(),
      redirect: "error",
      signal: controller.signal
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { error: text || "Wetboek API gaf geen geldige JSON terug." };
    }
    if (!response.ok) {
      const error = new Error("Wetboek is tijdelijk niet beschikbaar.");
      error.status = response.status;
      throw error;
    }
    if (cacheTtlMs > 0) wetboekApiCache.set(cacheKey, { cachedAt: now, payload });
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function sendMeosWetboekResponse(req, res, action, details, handler) {
  const session = requireMeosApiSession(req, res);
  if (!session) return true;
  try {
    await refreshMeosSessionAuthorization(session);
    requireMeosPermission(session, "canViewEntries");
    const payload = await handler(session);
    await appendMeosAudit(req, session, action, details);
    sendJson(res, 200, {
      ok: true,
      authenticated: true,
      csrfToken: session.csrfToken || "",
      ...payload
    });
  } catch (error) {
    await appendMeosAudit(req, session, `${action}.failed`, {
      ...details,
      error: "Wetboek data ophalen is mislukt.",
      status: error.status || 502
    }).catch((auditError) => console.error("MEOS auditfout:", auditError.message || auditError));
    console.error(`MEOS Wetboek API ${action} mislukt:`, error.message || error);
    const publicError = publicHttpError({ status: error.status || 502, message: error.message });
    sendJson(res, publicError.status, {
      ok: false,
      ...publicError.body
    }, meosErrorResponseHeaders(req, error));
  }
  return true;
}

async function sendMeosStoreResponse(req, res, action, details, handler, options = {}) {
  const session = requireMeosApiSession(req, res);
  if (!session) return true;
  try {
    await refreshMeosSessionAuthorization(session);
    requireMeosPermission(session, "canViewEntries");
    if (["people.list", "people.detail", "search"].includes(action) &&
        orpAccess(forwardedHost(req), session) !== "none" &&
        !meosRateLimitAllows(req, "meos-register", 50, 60000, meosRateLimitIdentity(session))) {
      throw meosRateLimitError("Te veel registerverzoeken met dit account. Wacht even en probeer opnieuw.");
    }
    if (options.permission) requireMeosPermission(session, options.permission, options.permissionMessage);
    const store = meosStoreForRequest(req, session, action);
    const scoped = store.scoped?.(session, action, details, null, req.headers["x-meos-background"]) || store;
    const payload = await handler(scoped, session);
    await appendMeosAudit(req, session, action, details);
    sendJson(res, 200, {
      ok: true,
      authenticated: true,
      csrfToken: session.csrfToken || "",
      ...payload
    });
  } catch (error) {
    await appendMeosAudit(req, session, `${action}.failed`, {
      ...details,
      error: "MEOS data ophalen is mislukt.",
      status: error.status || 500
    }).catch((auditError) => console.error("MEOS auditfout:", auditError.message || auditError));
    console.error(`MEOS API ${action} mislukt:`, error.message || error);
    const publicError = publicHttpError(error);
    sendJson(res, publicError.status, {
      ok: false,
      ...publicError.body
    }, meosErrorResponseHeaders(req, error));
  }
  return true;
}

async function sendMeosMutationResponse(req, res, action, details, handler, options = {}) {
  const session = requireMeosApiSession(req, res);
  if (!session) return true;
  try {
    await refreshMeosSessionAuthorization(session);
    if (!meosRateLimitAllows(
      req,
      "meos-mutation-user",
      Number(process.env.MEOS_MUTATION_USER_RATE_LIMIT_MAX || process.env.MEOS_MUTATION_RATE_LIMIT_MAX || 60),
      Number(process.env.MEOS_MUTATION_USER_RATE_LIMIT_WINDOW_MS || process.env.MEOS_MUTATION_RATE_LIMIT_WINDOW_MS || 60 * 1000),
      meosRateLimitIdentity(session)
    )) {
      throw meosRateLimitError("Te veel MEOS wijzigingen met jouw account kort achter elkaar.");
    }
    requireMeosCsrf(req, session);
    if (options.permission) requireMeosPermission(session, options.permission, options.permissionMessage);
    const body = options.readBody === false ? {} : await readMeosBody(req);
    if (!session.publicDemo) requireCurrentMeosSession(session);
    const store = meosStoreForRequest(req, session, action);
    const scoped = store.scoped?.(session, action, details, body) || store;
    const payload = await handler(scoped, session, body);
    await appendMeosAudit(req, session, action, {
      ...details,
      personId: payload.person?.id || "",
      personName: payload.person?.name || "",
      recordId: payload.record?.id || "",
      noteId: payload.note?.id || "",
      fineId: payload.fine?.id || "",
      processVerbalId: payload.processVerbal?.id || "",
      processVerbalStatus: payload.processVerbal?.status || "",
      deletedId: payload.deleted?.id || "",
      deletedType: payload.deleted?.type || "",
      articleIds: payload.record?.articleIds || payload.fine?.articleIds || [],
      calculatedTotals: payload.record?.calculatedTotals || null
    });
    sendJson(res, 200, {
      ok: true,
      authenticated: true,
      csrfToken: session.csrfToken || "",
      ...payload
    });
  } catch (error) {
    await appendMeosAudit(req, session, `${action}.failed`, {
      ...details,
      error: "MEOS wijziging opslaan is mislukt.",
      status: error.status || 500
    }).catch((auditError) => console.error("MEOS auditfout:", auditError.message || auditError));
    console.error(`MEOS API ${action} mislukt:`, error.message || error);
    const publicError = publicHttpError(error);
    sendJson(res, publicError.status, {
      ok: false,
      ...publicError.body
    }, meosErrorResponseHeaders(req, error));
  }
  return true;
}

function meosProcessVerbalFieldsFromBody(fields = {}) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return {};
  return Object.fromEntries(Object.entries(fields)
    .slice(0, 60)
    .map(([key, value]) => [meosText(key, "PV veld", { max: 80 }), meosText(value, "PV veldwaarde", { max: 2500 })])
    .filter(([key]) => key));
}

function meosProcessVerbalRelatedFromBody(related = {}) {
  if (!related || typeof related !== "object" || Array.isArray(related)) return {};
  return {
    personId: meosText(related.personId, "PV persoon", { max: 120 }),
    personName: meosText(related.personName, "PV persoon naam", { max: 160 }),
    personBirthDate: meosText(related.personBirthDate, "PV persoon geboortedatum", { max: 80 }),
    personBsn: meosText(related.personBsn, "PV persoon BSN", { max: 80 }),
    personFingerprint: meosText(related.personFingerprint, "PV persoon vingerafdruk", { max: 80 }),
    vehiclePlate: meosText(related.vehiclePlate, "PV voertuig", { max: 40 }).toUpperCase(),
    vehicleLabel: meosText(related.vehicleLabel, "PV voertuig label", { max: 180 }),
    warrantId: meosText(related.warrantId, "PV arrestatiebevel", { max: 120 }),
    warrantLabel: meosText(related.warrantLabel, "PV arrestatiebevel label", { max: 220 }),
    entryType: meosText(related.entryType, "PV registratie type", { max: 40 }),
    entryId: meosText(related.entryId, "PV registratie", { max: 120 }),
    entryLabel: meosText(related.entryLabel, "PV registratie label", { max: 220 }),
    parentProcessVerbalId: meosText(related.parentProcessVerbalId, "Aanvullend PV", { max: 120 }),
    parentProcessVerbalTitle: meosText(related.parentProcessVerbalTitle, "Aanvullend PV titel", { max: 220 })
  };
}

function meosProcessVerbalFromBody(body = {}, session = null, options = {}) {
  const allowedTypes = new Set(["bevindingen", "aanhouding", "verhoor", "onderzoek", "inbeslagneming", "aangifte", "relaas"]);
  const type = meosText(body.type, "PV soort", { max: 40, fallback: "bevindingen" });
  if (!allowedTypes.has(type)) {
    const error = new Error("Ongeldig proces-verbaal format.");
    error.status = 400;
    throw error;
  }
  const status = String(body.status || "concept").trim().toLowerCase() === "definitief" ? "definitief" : "concept";
  const linkedPerson = options.person || null;
  const related = meosProcessVerbalRelatedFromBody(body.related);
  if (linkedPerson) {
    related.personId = String(linkedPerson.id || "").trim();
    related.personName = String(linkedPerson.name || "").trim();
    related.personBirthDate = String(linkedPerson.birthDate || "").trim();
    related.personBsn = String(linkedPerson.bsn || "").trim();
    related.personFingerprint = String(linkedPerson.fingerprint || "").trim();
  }
  return {
    type,
    status,
    title: meosText(body.title, "PV titel", { max: 180 }),
    date: meosText(body.date, "Datum", { max: 40, fallback: meosTodayDate() }),
    location: meosText(body.location, "Locatie", { max: 160 }),
    subjectName: linkedPerson?.name || meosText(body.subjectName, "Betrokkene", { max: 160 }),
    subjectBirthDate: linkedPerson?.birthDate || meosText(body.subjectBirthDate, "Geboortedatum", { max: 80 }),
    subjectBsn: linkedPerson?.bsn || meosText(body.subjectBsn, "BSN", { max: 80 }),
    subjectFingerprint: linkedPerson?.fingerprint || meosText(body.subjectFingerprint, "Vingerafdruk", { max: 80 }),
    summary: meosText(body.summary, "Samenvatting", { max: 1000 }),
    participants: body.participants,
    fields: meosProcessVerbalFieldsFromBody(body.fields),
    related,
    createdBy: meosCreatedBy(session),
    createdByKey: meosActorKey(session)
  };
}

const { handleMeosApiRoute } = createMeosApiRoutes({
  requireMeosApiSession,
  appendMeosAudit,
  sendJson,
  sendHtml,
  writeHeadSecure,
  getMeosStore,
  meosSourceForSession: (req, session) =>
    selectOrpStore(forwardedHost(req), session, "data.snapshot")?.source || meosStoreConfigFromEnv(),
  sendMeosStoreResponse,
  sendMeosWetboekResponse,
  sendMeosMutationResponse,
  fetchWetboekApiJson,
  meosPathParam,
  meosNestedPathParam,
  meosEntryPathParams,
  meosRecordFromBody,
  meosShouldCreateFine,
  meosFineFromBody,
  meosNoteFromBody,
  meosProcessVerbalFromBody,
  meosProcessVerbalAccessFromSession,
  readMeosAuditLog,
  getMeosSession,
  refreshMeosSessionAuthorization,
  requireMeosCsrf,
  meosFallbackProfile,
  deleteMeosSession,
  clearMeosSessionCookie,
  discordConfigured,
  meosCallbackUrl,
  safeMeosReturnTo,
  rememberOAuthState,
  meosHomeUrl,
  clearOverheidCookies,
  authCookie,
  hostAuthCookie,
  returnToCookie,
  loginPage,
  isLspdPublicDemoRequest
});

async function handleRequest(req, res) {
  const url = new URL(req.url, requestBaseUrl(req));
  if (req.method === "GET" && serveMeosStatic(req, res, url)) return;

  if (shouldRejectMutation(req, appBaseUrl)) {
    sendJson(res, 403, { ok: false, error: "Ongeldige origin." });
    return;
  }

  if (url.pathname === "/api/meos/login" && !meosRateLimitAllows(
    req,
    "meos-login",
    Number(process.env.MEOS_LOGIN_RATE_LIMIT_MAX || 30),
    Number(process.env.MEOS_LOGIN_RATE_LIMIT_WINDOW_MS || 10 * 60 * 1000)
  )) {
    sendJson(res, 429, { ok: false, error: "Te veel MEOS loginpogingen. Wacht even en probeer opnieuw." });
    return;
  }

  if (url.pathname.startsWith("/api/meos/") && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !meosRateLimitAllows(
    req,
    "meos-mutation",
    Number(process.env.MEOS_MUTATION_RATE_LIMIT_MAX || 60),
    Number(process.env.MEOS_MUTATION_RATE_LIMIT_WINDOW_MS || 60 * 1000)
  )) {
    sendJson(res, 429, { ok: false, error: "Te veel MEOS wijzigingen kort achter elkaar." });
    return;
  }

  if (url.pathname === "/assets/orp-overheid-background.png" && req.method === "GET") {
    const assetPath = path.join(__dirname, "assets", "orp-overheid-background.png");
    fs.readFile(assetPath, (error, data) => {
      if (error) {
        writeHeadSecure(res, 404);
        res.end("Not found");
        return;
      }
      writeHeadSecure(res, 200, {
        "Content-Type": "image/png",
        "Content-Length": Buffer.byteLength(data),
        "Cache-Control": "no-store"
      });
      res.end(data);
    });
    return;
  }

  if (url.pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      service: "overheid-router",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      configuredRoutes: roleRoutes.filter((route) => route.roleId).map((route) => route.key)
    });
    return;
  }

  if (await handleMeosApiRoute(req, res, url)) return;

  if (url.pathname === "/" && req.method === "GET") {
    const choices = choicesFromCookie(req);
    if (choices.length) {
      const returnTo = returnToFromCookie(req);
      writeHeadSecure(res, 200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": clearOverheidCookies(["orp_overheid_choices", "orp_overheid_return_to"], req)
      });
      res.end(choicePage(choices, returnTo));
      return;
    }
    sendHtml(res, 200, loginPage());
    return;
  }

  if (url.pathname === "/api/auth/login" && req.method === "GET") {
    if (isMeosHost(req)) {
      const returnTo = safeMeosReturnTo(url.searchParams.get("returnTo") || "/dashboard");
      writeHeadSecure(res, 302, {
        Location: `/api/meos/login?returnTo=${encodeURIComponent(returnTo)}`
      });
      res.end();
      return;
    }
    if (!discordConfigured()) {
      sendHtml(res, 500, loginPage("Discord of organisatie rollen ontbreken in .env."));
      return;
    }
    const state = crypto.randomBytes(24).toString("hex");
    const redirectUri = callbackUrl(req);
    const returnTo = returnToFromRequest(req, url);
    rememberOAuthState(state, { redirectUri, returnTo });
    const params = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "identify guilds.members.read",
      state
    });
    writeHeadSecure(res, 302, {
      Location: `https://discord.com/api/oauth2/authorize?${params}`,
      "Set-Cookie": [
        ...clearOverheidCookies(["orp_overheid_state", "orp_overheid_redirect", "orp_overheid_return_to", "orp_overheid_choices"], req),
        authCookie("orp_overheid_state", state, 600, req),
        authCookie("orp_overheid_redirect", redirectUri, 600, req),
        returnToCookie(returnTo, req)
      ]
    });
    res.end();
    return;
  }

  if (url.pathname === "/auth/discord/callback" && req.method === "GET") {
    try {
      const cookies = parseCookies(req);
      const returnedState = url.searchParams.get("state");
      const rememberedState = getOAuthState(returnedState);
      const expectedState = cookies.orp_overheid_state;
      if (!rememberedState || !timingSafeTextEqual(expectedState, returnedState)) {
        writeHeadSecure(res, 400, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, private",
          "Set-Cookie": clearOverheidCookies(["orp_overheid_state", "orp_overheid_redirect", "orp_overheid_return_to", "orp_overheid_choices"], req)
        });
        res.end(loginPage("Discord login sessie klopt niet. Probeer opnieuw."));
        return;
      }
      takeOAuthState(returnedState);
      const returnTo = rememberedState?.returnTo || returnToFromCookie(req);
      const isMeosLogin = rememberedState?.surface === "meos" || isMeosHost(req) || returnTo === "/meos";
      const redirectUri = rememberedState?.redirectUri || (isMeosLogin ? meosCallbackUrl(req) : cookies.orp_overheid_redirect || callbackUrl(req));
      const token = await exchangeCode(url.searchParams.get("code"), redirectUri);
      const user = await getDiscordUser(token.access_token);
      const member = await getGuildMember(token.access_token);
      const roles = new Set(member.roles || []);
      const matches = matchingRoutesForRoles(roleRoutes, roles, user.id);
      const meosMatches = isMeosLogin
        ? matchingRoutesForRoles(meosRoleRoutes, roles, user.id)
        : [];

      if (isMeosLogin && !meosMatches.length) {
        sendHtml(res, 403, loginPage("Geen MEOS-, Defensie- of Politie-rol gevonden op Discord."));
        return;
      }

      if (!isMeosLogin && !matches.length) {
        sendHtml(res, 403, loginPage("Geen Defensie- of Politie-rol gevonden op Discord."));
        return;
      }

      if (isMeosLogin) {
        const profile = await meosProfileForDiscordUser(user, meosMatches, member);
        if (!profile) {
          sendHtml(res, 403, loginPage("Geen actief personeelsprofiel gevonden in Defensie of Politie voor jouw Discord-account."));
          return;
        }
        profile.permissions = meosPermissionsForMember(roles, profile.matchedOrganizations || meosOrganizationPriority(meosMatches), user.id);
        const sessionId = rememberMeosSession(profile);
        writeHeadSecure(res, 302, {
          Location: rememberedState?.meosHomeUrl || meosHomeUrl(req),
          "Set-Cookie": [
            ...clearOverheidCookies(["orp_overheid_state", "orp_overheid_redirect", "orp_overheid_return_to", "orp_overheid_choices"], req),
            meosSessionCookie(sessionId, req)
          ]
        });
        res.end();
        return;
      }

      if (matches.length === 1) {
        writeHeadSecure(res, 302, {
          Location: targetPortalUrl(matches[0], returnTo),
          "Set-Cookie": clearOverheidCookies(["orp_overheid_state", "orp_overheid_redirect", "orp_overheid_return_to"], req)
        });
        res.end();
        return;
      }

      writeHeadSecure(res, 302, {
        Location: "/",
        "Set-Cookie": [
          ...clearOverheidCookies(["orp_overheid_state", "orp_overheid_redirect", "orp_overheid_choices", "orp_overheid_return_to"], req),
          choiceCookie(matches, req),
          returnToCookie(returnTo, req)
        ]
      });
      res.end();
      return;
    } catch (error) {
      console.error("Overheid router Discord login mislukt:", error.message || error);
      sendHtml(res, 500, loginPage("Aanmelden via Discord is mislukt. Controleer callback URL, client secret en rollen."));
      return;
    }
  }

  sendHtml(res, 404, loginPage("Pagina niet gevonden."));
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error("Overheid router fout:", error.message || error);
    sendJson(res, 500, { error: "Interne serverfout" });
  });
});

configureHttpServerSecurity(server);

server.listen(port, bindHost, () => {
  console.log(`ORP Overheid router draait op ${appBaseUrl}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
