"use strict";

const { PilotDesk, trackSearch, rememberOpened } = require("./meos-desk");
const { createCitizenLookup } = require("./meos-orp-citizens");

function orpAccess(host, session, env = process.env) {
  const profile = session?.profile;
  const discordId = String(profile?.discordId || "");
  if (host !== "meos.orpoverheid.nl" || session?.publicDemo || !String(profile?.portalPersonId || "").trim()
    || profile?.permissions?.canViewEntries !== true || !/^\d{17,20}$/.test(discordId)) return "none";
  if (String(env.MEOS_ORP_DISCORD_IDS || "").split(/[,\s]+/).includes(discordId)) return "pilot";
  return env.MEOS_ORP_SEARCH_ALL === "true" ? "search" : "none";
}

async function byBsn(lookup, value) {
  const id = String(value || "").trim().toUpperCase();
  if (!/^ORP-BSN-\d{8}$/.test(id)) return null;
  const [row] = await lookup(id, "bsn");
  return row?.id === id ? row : null;
}

function registerSource(configured, searchOnly) {
  return {
    type: "orp", label: "ORP-burgerregister", live: true, configured, searchOnly,
    capabilities: { vehicles: false, warrants: false, houses: false, licenses: false }
  };
}

async function checkRegister(lookup, dataSource, extra = {}) {
  const diagnostics = () => ({ ...lookup.stats(), ...extra });
  try {
    await lookup("MEOSKoppelingscontroleZonderPersoon", "name", { fresh: true });
    return { dataSource, diagnostics: diagnostics(), ok: true, message: "Het burgerregister is bereikbaar." };
  } catch (error) {
    return { dataSource, diagnostics: diagnostics(), ok: false, message: error.message };
  }
}

// Only these reads use the directory. All other actions retain their original
// store. No pilot case repository, signal data or write methods are exposed.
const directoryReads = new Set(["data.snapshot", "data.health", "people.list", "people.detail", "search", "desk.read"]);
function createOrpStores({ env = process.env, fetchImpl, now } = {}) {
  const apiKey = String(env.ORP_API_KEY || "").trim();
  const lookup = createCitizenLookup({ apiKey, fetchImpl, now });
  const source = registerSource(Boolean(apiKey), true);
  let pilot;
  return function select(host, session, action) {
    const access = orpAccess(host, session, env);
    if (access === "pilot") {
      if (!pilot) {
        pilot = new OrpMeosStore({ env, lookup });
        pilot.startBackups();
      }
      return pilot;
    }
    if (access !== "search" || !directoryReads.has(action)) return null;
    return {
      source,
      async snapshot() {
        return { dataSource: source, people: [], vehicles: [], warrants: [], generatedAt: new Date().toISOString() };
      },
      async listPeople({ query, field = "all", limit = 10 } = {}) {
        await trackSearch(session, query, field);
        const rows = await lookup(query, field, { suggest: true });
        return rows.slice(0, Math.min(10, Math.max(1, Number(limit) || 10)));
      },
      async search(options) {
        return { people: await this.listPeople(options), vehicles: [] };
      },
      async getPerson(value) {
        const row = await byBsn(lookup, value);
        if (row) rememberOpened(session, row);
        return row;
      },
      async dashboard() {
        return { opened: session.opened || [], searches: session.searches || [] };
      },
      async sourceHealth() {
        return checkRegister(lookup, source);
      }
    };
  };
}

// Reuse the locked MEOS case writer. The pilot never queries FiveM or shares
// records, PVs or general notes with the other stores, even on a PostgreSQL host.
class OrpMeosStore extends PilotDesk {
  constructor({ env = process.env, fetchImpl, now, lookup } = {}) {
    const basePath = String(env.MEOS_CASE_DATA_PATH || "").trim() || "meos-case-data.json";
    super({ caseDataPath: basePath + ".orp-pilot.json", localCasesOnly: true }, env);
    const apiKey = String(env.ORP_API_KEY || "").trim();
    this.lookup = lookup || createCitizenLookup({ apiKey, fetchImpl, now });
    this.source = registerSource(Boolean(apiKey), false);
  }

  async snapshot() {
    // The citizens endpoint is search-only. There is no bulk import.
    return { dataSource: this.source, people: [], vehicles: [], warrants: [], generatedAt: new Date().toISOString() };
  }

  async listPeople({ query, field, limit = 10 } = {}) {
    if (this.context) await this.trackSearch(query, field);
    const people = await this.lookup(query, field, { suggest: true });
    if (people.length) {
      const signals = (await this.readCaseData()).desk?.signals || [];
      for (const person of people) {
        const labels = signals.filter(r => r.personId === person.id && !r.closedAt && (!r.until || Date.parse(r.until) > Date.now())).map(r => r.type);
        if (labels.length) person.alerts = labels;
      }
    }
    return people.slice(0, Math.min(10, Math.max(1, Number(limit) || 10)));
  }

  async getPerson(value) {
    const row = await byBsn(this.lookup, value);
    if (!row) return null;
    const person = {
      ...row, licenses: [], vehicles: [], houses: [], arrestWarrants: [],
      records: [], notes: [], fines: []
    };
    return this.decorate(person);
  }

  async sourceHealth() {
    return checkRegister(this.lookup, this.source, {
      backup: this.backup.lastDay(), storage: this.database ? "PostgreSQL" : "JSON"
    });
  }
}

module.exports = { OrpMeosStore, orpAccess, createOrpStores };
