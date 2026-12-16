"use strict";

const { PilotDesk } = require("./meos-desk");
const { createCitizenLookup } = require("./meos-orp-citizens");

function usesOrpPilot(host, session, ids = process.env.MEOS_ORP_DISCORD_IDS) {
  const profile = session?.profile;
  const discordId = String(profile?.discordId || "");
  return host === "meos.orpoverheid.nl" && !session?.publicDemo
    && Boolean(profile?.portalPersonId) && profile?.permissions?.canViewEntries === true
    && /^\d{17,20}$/.test(discordId) && String(ids || "").split(/[,\s]+/).includes(discordId);
}

// Reuse the locked MEOS case writer. The pilot never queries FiveM or shares
// records, PVs or general notes with the other stores, even on a PostgreSQL host.
class OrpMeosStore extends PilotDesk {
  constructor({ env = process.env, fetchImpl, now } = {}) {
    const basePath = String(env.MEOS_CASE_DATA_PATH || "").trim() || "meos-case-data.json";
    super({ caseDataPath: basePath + ".orp-pilot.json", localCasesOnly: true }, env);
    const apiKey = String(env.ORP_API_KEY || "").trim();
    this.lookup = createCitizenLookup({ apiKey, fetchImpl, now });
    this.source = {
      type: "orp", label: "ORP-burgerregister", live: true, configured: Boolean(apiKey),
      capabilities: { vehicles: false, warrants: false, houses: false, licenses: false }
    };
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
    const id = String(value || "").trim().toUpperCase();
    if (!/^ORP-BSN-\d{8}$/.test(id)) return null;
    const [row] = await this.lookup(id, "bsn");
    if (!row || row.id !== id) return null;
    const person = {
      ...row, licenses: [], vehicles: [], houses: [], arrestWarrants: [],
      records: [], notes: [], fines: []
    };
    return this.decorate(person);
  }

  async sourceHealth() {
    const dataSource = this.source;
    const diagnostics = () => ({ ...this.lookup.stats(), backup: this.backup.lastDay(), storage: this.database ? "PostgreSQL" : "JSON" });
    try {
      await this.lookup("MEOSKoppelingscontroleZonderPersoon", "name", { fresh: true });
      return { dataSource, diagnostics: diagnostics(), ok: true, message: "Het burgerregister is bereikbaar." };
    } catch (error) {
      return { dataSource, diagnostics: diagnostics(), ok: false, message: error.message };
    }
  }
}

module.exports = { OrpMeosStore, usesOrpPilot };
