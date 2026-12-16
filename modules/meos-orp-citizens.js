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

function createCitizenLookup({ apiKey, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  let requests = [];
  let retryAt = 0;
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
    if (field !== "name") {
      if (rows.some(person => person[field] !== value)) throw problem(502, "Afwijkend nummer in het burgerregister.");
      if (rows.length > 1) throw problem(409, "Het nummer is niet uniek. Er is niets gekoppeld.");
    }
    return rows;
  }

  async function lookup(field, value) {
    const key = field + "=" + value.toLowerCase();
    const cached = cache.get(key);
    if (cached?.expires > now()) return cached.rows;
    if (!pending.has(key)) {
      pending.set(key, request(field, value).then(rows => {
        if (cache.size >= 200) cache.delete(cache.keys().next().value);
        cache.set(key, { rows, expires: now() + (rows.length ? 30000 : 3000) });
        return rows;
      }).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  return async function search(query, field) {
    const queries = queriesFor(query, field);
    const rows = (await Promise.all(queries.map(([key, value]) => lookup(key, value)))).flat();
    return rows.filter((row, i) => queries.length === 1 || !row.id || rows.findIndex(p => p.id === row.id) === i)
      .map(row => ({ ...row }));
  };
}

module.exports = { createCitizenLookup };
