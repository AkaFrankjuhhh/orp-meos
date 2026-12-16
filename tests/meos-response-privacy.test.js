"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createMeosApiRoutes } = require("../modules/meos-api-routes");
const { createMeosStore } = require("../modules/meos-store");
const { publicHttpError, configureHttpServerSecurity } = require("../modules/http-security");

function setup(canViewDataHealth) {
  const internal = "server-only";
  const session = {
    expiresAt: Date.now() + 10000, createdAt: new Date().toISOString(), csrfToken: "test",
    profile: {
      name: "Officer", rank: "Test", serviceNumber: "007", organizationKey: "politie",
      discordId: "123", portalPersonId: internal, identityLinkedBy: internal,
      portalNickname: internal, discordUsername: internal, permissions: { canViewDataHealth }
    }
  };
  const source = {
    type: "orp", searchOnly: true, configured: true, capabilities: { vehicles: false },
    lastError: { message: internal }, caseStorage: { path: internal }, apiKey: internal
  };
  const store = { snapshot: async () => ({ dataSource: source, people: [], unexpected: internal }) };
  const events = [];
  const { handleMeosApiRoute } = createMeosApiRoutes({
    getMeosSession: () => session,
    requireMeosApiSession: () => session,
    refreshMeosSessionAuthorization: async () => events.push("refresh"),
    appendMeosAudit: async (req, session, action, details) => events.push([action, details.status]),
    meosSourceForSession: () => source,
    sendJson: (res, status, body) => Object.assign(res, { status, body }),
    sendMeosStoreResponse: async (req, res, action, details, handler) =>
      Object.assign(res, { status: 200, body: await handler(store, session) })
  });
  async function get(route) {
    const res = {};
    assert.equal(await handleMeosApiRoute({ method: "GET" }, res, new URL("/api/meos/" + route, "https://example.test")), true);
    assert.doesNotMatch(JSON.stringify(res.body), /server-only/);
    return res;
  }
  return { get, events };
}

test("MEOS keeps internal identity fields and store diagnostics out of browser payloads", async () => {
  const { get } = setup(false);
  const { body } = await get("session");
  assert.equal(body.profile.name, "Officer");
  assert.equal(body.profile.permissions.canViewDataHealth, false);
  assert.equal(body.csrfToken, "test");
  const { data } = (await get("data")).body;
  assert.equal(data.dataSource.searchOnly, true);
  assert.equal(data.dataSource.configured, true);
  assert.deepEqual(data.people, []);
});

test("MEOS session diagnostics require refreshed health permission and log the decision", async () => {
  for (const granted of [false, true]) {
    const { get, events } = setup(granted);
    const res = await get("session/debug");
    assert.equal(res.status, granted ? 200 : 403);
    assert.deepEqual(events, ["refresh", ["session.debug", res.status]]);
    assert.equal(res.body.profile, undefined);
    assert.equal(res.body.csrfToken, undefined);
    assert.equal(Boolean(res.body.session), granted);
  }
});

test("MEOS keeps 5xx details private and bounds server request time", () => {
  const error = publicHttpError(new Error("server-only"));
  assert.equal(error.status, 500);
  assert.doesNotMatch(JSON.stringify(error), /server-only/);
  assert.equal(publicHttpError({ status: 429, message: "Later" }).body.error, "Later");
  const server = configureHttpServerSecurity({});
  assert.ok(server.headersTimeout > 0 && server.headersTimeout <= server.requestTimeout);
  assert.ok(server.maxRequestsPerSocket > 0);
});

test("demo report capacity is per preview and does not change primary defaults", async () => {
  const demo = createMeosStore({ dataSource: "demo", maxProcessVerbals: 0, runtime: false });
  await assert.rejects(demo.addProcessVerbal({}), { status: 409 });
  const primary = createMeosStore({ dataSource: "demo", runtime: false });
  assert.equal(primary.store.maxProcessVerbals, Infinity);
});

test("a delayed Discord refresh cannot restore a signed-out MEOS session", async () => {
  const source = require("node:fs").readFileSync(require.resolve("../overheid-server"), "utf8");
  const refreshCode = source.slice(source.indexOf("function requireCurrentMeosSession("),
    source.indexOf("function targetLoginUrl("));
  for (const temporaryFailure of [false, true]) {
    const session = { id: "session", profile: { discordId: "123" }, expiresAt: Date.now() + 60000,
      authorizationCheckedAt: Date.now() };
    const meosSessions = new Map([[session.id, session]]);
    const refresh = require("node:vm").runInNewContext(refreshCode + "\nrefreshMeosSessionAuthorization", {
      meosSessions, meosAuthorizationMaxStaleMs: 1800000,
      getGuildMemberAsBot: async () => {
        meosSessions.delete(session.id);
        if (temporaryFailure) throw new Error("temporarily offline");
        return { roles: ["test"] };
      },
      matchingRoutesForRoles: () => ["test"], meosRoleRoutes: [], meosOrganizationPriority: () => ["test"],
      portalIdentityForDiscordId: async () => ({ person: { id: "test" } }),
      portalPersonDisplayName: () => "Officer", meosPermissionsForMember: () => ({})
    });
    await assert.rejects(refresh(session, { force: true }), { status: 401 });
    assert.equal(meosSessions.size, 0);
  }
});
