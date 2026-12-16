"use strict";

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

const prefixes = { bsn: "ORP-BSN-", fingerprint: "ORP-V-" };

function identifier(value, field) {
  const raw = String(value ?? "").trim().toUpperCase();
  const prefix = prefixes[field];
  const digits = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  return /^\d{8}$/.test(digits) ? prefix + digits : "";
}

// No partial identity queries and never send a birth date or an ID as a name.
function queriesFor(query, field = "all") {
  const value = String(query || "").trim().normalize("NFC");
  if (!value || value.length > 160 || /[\u0000-\u001f]/.test(value)) return [];
  const matches = Object.keys(prefixes)
    .filter(key => field === "all" || field === key)
    .map(key => [key, identifier(value, key)])
    .filter(([, id]) => id);
  if (matches.length) return matches;
  if (!["all", "name"].includes(field) || value.length < 3 || /^orp(?:-|$)/i.test(value)
    || !/^[\p{L}\p{M} .'\u2019-]+$/u.test(value) || !/\p{L}/u.test(value)) return [];
  return [["name", value.replace(/\s+/g, " ")]];
}

function citizen(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) throw problem(502, "Ongeldige burgergegevens.");
  const text = value => typeof value === "string" ? value.trim().slice(0, 160) : "";
  const bsn = identifier(row.bsn, "bsn");
  const fingerprint = identifier(row.fingerprint, "fingerprint");
  const name = [text(row.firstname), text(row.lastname)].filter(Boolean).join(" ") || text(row.name);
  if (!name && !bsn && !fingerprint) throw problem(502, "Onbekend formaat van het burgerregister.");
  const date = text(row.date_of_birth);
  return {
    id: bsn, bsn, fingerprint, name: name || "Naam onbekend",
    birthDate: date.replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$3-$2-$1"),
    gender: ["m", "f"].includes(row.sex) ? (row.sex === "m" ? "M" : "V") : "Onbekend",
    height: Number.isInteger(row.height) && row.height > 0 && row.height <= 300 ? String(row.height) : "",
    status: "Niet beschikbaar via het burgerregister"
  };
}

async function parseResponse(response) {
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error();
      chunks.push(chunk);
    }
    const { data } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(data) || data.length > 10) throw new Error();
    return data.map(citizen);
  } catch {
    throw problem(502, "Het burgerregister gaf een ongeldig antwoord.");
  }
}

// Suggest only close matches. Never approximate an identifier or auto-select someone.
function closeName(name, query) {
  const clean = s => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const needle = clean(query);
  return [clean(name), ...clean(name).split(" ")].some(word => {
    let costs = Array.from({ length: needle.length + 1 }, (_, i) => i);
    for (const char of word.slice(0, needle.length + 1)) {
      const next = [costs[0] + 1];
      for (let i = 0; i < needle.length; i++) {
        next.push(Math.min(next[i] + 1, costs[i+1] + 1, costs[i] + (char === needle[i] ? 0 : 1)));
      }
      if (next.at(-1) <= 1) return true;
      costs = next;
    }
    return false;
  });
}

function createCitizenLookup({ apiKey, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  let requests = [];
  let retryAt = 0;
  let lastSuccess = "", lastError = "", remaining = null;
  const samples = [];
  const busy = () => problem(429, "Het burgerregister is druk. Probeer het over een minuut opnieuw.");

  async function request(field, value) {
    if (!apiKey) throw problem(503, "ORP_API_KEY is niet ingesteld.");
    const start = now();
    requests = requests.filter(time => start - time < 60000);
    if (start < retryAt || requests.length >= 50) throw busy();
    requests.push(start);
    const url = new URL("https://portal.oranjestadrp.nl/api/v1/citizens");
    url.searchParams.set(field, value);
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
    } catch {
      throw problem(503, "Het burgerregister is tijdelijk onbereikbaar.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) {
        const delay = Math.min(300, Math.max(1, Number(response.headers.get("retry-after")) || 60));
        retryAt = now() + delay * 1000;
        throw busy();
      }
      if ([401, 403].includes(response.status)) throw problem(503, "Controleer ORP_API_KEY en de scope citizen.basic.");
      throw problem(502, "Het burgerregister kon het verzoek niet verwerken.");
    }
    const rows = await parseResponse(response);
    const quota = response.headers?.get("x-ratelimit-remaining") ?? response.headers?.get("ratelimit-remaining");
    remaining = /^\d+$/.test(quota) ? Number(quota) : null;
    if (field !== "name") {
      if (rows.some(person => person[field] !== value)) throw problem(502, "Afwijkend nummer in het burgerregister.");
      if (rows.length > 1) throw problem(409, "Het nummer is niet uniek. Er is niets gekoppeld.");
    }
    return rows;
  }

  async function lookup(field, value, fresh) {
    const key = field + "=" + value.toLowerCase();
    const cached = cache.get(key);
    if (!fresh && cached?.expires > now()) return cached.rows;
    if (!pending.has(key)) {
      const start = now();
      pending.set(key, request(field, value).then(rows => {
        lastSuccess = new Date(now()).toISOString();
        lastError = "";
        samples.push(now() - start);
        if (samples.length > 50) samples.shift();
        if (cache.size >= 200) cache.delete(cache.keys().next().value);
        cache.set(key, { rows, expires: now() + (rows.length ? 30000 : 3000) });
        return rows;
      }).catch(error => { lastError = error.status || 503; throw error; }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  async function search(query, field, { fresh, suggest } = {}) {
    const queries = queriesFor(query, field);
    const rows = (await Promise.all(queries.map(([key, value]) => lookup(key, value, fresh)))).flat();
    if (suggest && !rows.length && queries[0]?.[0] === "name" && queries[0][1].length >= 5) {
      const value = queries[0][1];
      const prefix = value.slice(0, 3);
      if (/^\p{L}{3}$/u.test(prefix)) {
        const nearby = await lookup("name", prefix);
        return nearby.filter(row => closeName(row.name, value)).map(row => ({ ...row, suggestion: true }));
      }
    }
    return rows.filter((row, i) => queries.length === 1 || !row.id || rows.findIndex(p => p.id === row.id) === i)
      .map(row => ({ ...row }));
  }
  search.stats = () => ({ lastSuccess, lastError, remaining,
    averageMs: samples.length ? Math.round(samples.reduce((a,b) => a+b, 0) / samples.length) : null });
  return search;
}

module.exports = { createCitizenLookup };
