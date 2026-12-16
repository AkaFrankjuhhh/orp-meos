"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { FiveMMeosStore } = require("./meos-store-fivem");
const { dailyBackup, pilotDatabase } = require("./meos-pilot-storage");

const types = ["Gezocht voor verhoor", "Actief arrestatiebevel", "Vermist persoon", "Contact opnemen met recherche", "Contact opnemen met OVJ"];
const visible = row => !row.closedAt && (!row.until || Date.parse(row.until) > Date.now());
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const actorKey = profile => "discord:" + profile.discordId;
function event(desk, action, actor, personId) {
  const item = { id: randomUUID(), at: new Date().toISOString(), action, actor, personId };
  desk.events = [item, ...(desk.events || [])].slice(0, 5000);
  return item;
}

function expiry(start) {
  const date = new Date(start);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + 1, 1);
  const end = new Date(date);
  end.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.setUTCDate(Math.min(day, end.getUTCDate()));
}

// A5: a subsequent custodial conviction while active extends the running period.
function partitionRecords(records, now = Date.now()) {
  const archived = [], active = [];
  let extensionStart = Infinity;
  for (const row of [...records].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const start = Date.parse(row.createdAt);
    const ownEnd = expiry(start);
    if (ownEnd <= now && ownEnd <= extensionStart) archived.push(row);
    else {
      active.push(row);
      if (row.calculatedTotals?.jailMonths > 0 && Number.isFinite(start)) extensionStart = start;
    }
  }
  return { active, archived };
}

async function trackSearch(session, query, field, onLimit) {
  if (!session) return;
  const now = Date.now();
  session.searchTimes = (session.searchTimes || []).filter(time => time > now - 60000);
  if (session.searchTimes.length >= 35) {
    if (!session.warnedAt || now - session.warnedAt > 60000) {
      session.warnedAt = now;
      await onLimit?.();
    }
    fail(429, "Veel zoekopdrachten achter elkaar. Wacht even.");
  }
  session.searchTimes.push(now);
  const q = String(query || "").trim().slice(0, 120);
  if (q.length >= 3) session.searches = [{ q, field }, ...(session.searches || []).filter(row =>
    row.field !== field || !q.toLowerCase().startsWith(row.q.toLowerCase()))].slice(0, 10);
}

function rememberOpened(session, person) {
  session.opened = [{ id: person.id, name: person.name }, ...(session.opened || []).filter(r => r.id !== person.id)].slice(0, 10);
}

class PilotDesk extends FiveMMeosStore {
  constructor(options, env) {
    super(options);
    this.database = pilotDatabase(env.MEOS_ORP_DATABASE_URL, () => super.readCaseData());
    this.backup = dailyBackup(env.MEOS_ORP_BACKUP_DIR || this.caseDataPath + ".backups", () => this.readCaseData());
  }

  startBackups() {
    void this.backup();
    setInterval(this.backup, 3600000).unref();
  }

  scoped(session, action, details, body, background) {
    // All request state stays off the shared store and upstream cache.
    const scope = Object.create(this);
    scope.context = { session, profile: session.profile, action, details, background };
    if (body && (action.endsWith(".add") || action === "desk.update")) {
      scope.context.key = createHash("sha256").update(JSON.stringify([actorKey(session.profile), action, details, body])).digest("hex");
    }
    return scope;
  }

  async readCaseData() {
    return this.database ? this.database.access() : super.readCaseData();
  }

  async mutateCaseData(edit) {
    const ctx = this.context;
    const change = async data => {
      const desk = data.desk ||= {};
      if (ctx?.key) {
        desk.recent = (desk.recent || []).filter(r => r.time > Date.now() - 30000);
        if (desk.recent.some(r => r.key === ctx.key)) fail(409, "Deze invoer is al opgeslagen. Ververs het overzicht.");
        desk.recent.push({ time: Date.now(), key: ctx.key });
      }
      const result = await edit(data);
      if (ctx && /^(records|fines|notes)\.(delete|add)$/.test(ctx.action)) {
        const [type, action] = ctx.action.split(".");
        const label = { records: "Strafblad", fines: "Boete", notes: "Notitie" }[type];
        const removed = action === "delete";
        const item = event(desk, label + (removed ? " verwijderd" : " toegevoegd"), ctx.profile.name, ctx.details.person.toUpperCase());
        if (removed && result) {
          desk.trash ||= {};
          desk.trash[item.id] = { personId: item.personId, type, row: result, label, at: item.at };
        }
      }
      return result;
    };
    const result = await (this.database ? this.database.access(change) : super.mutateCaseData(change));
    await this.backup();
    return result;
  }

  async trackSearch(query, field) {
    const session = this.context?.session;
    return trackSearch(session, query, field, () =>
      this.mutateCaseData(data => event(data.desk, "Zoeklimiet bereikt", session.profile.name, "")));
  }

  async decorate(person) {
    const ctx = this.context;
    const recentlySeen = ctx?.session.opened?.[0]?.id === person.id;
    if (ctx?.action === "people.detail" && !(ctx.background && recentlySeen)) {
      await this.mutateCaseData(data => event(data.desk, "Profiel geopend", ctx.profile.name, person.id));
      rememberOpened(ctx.session, person);
    }
    const data = await this.readCaseData();
    this.mergeCaseData([person], data);
    const desk = data.desk || {};
    person.signals = (desk.signals || []).filter(r => r.personId === person.id && visible(r));
    const { active, archived } = partitionRecords(person.records);
    person.records = active;
    if (ctx?.profile.permissions.canViewAudit) {
      person.archived = archived;
      person.history = (desk.events || []).filter(r => r.personId === person.id).slice(0, 80);
      person.removed = Object.entries(desk.trash || {}).filter(([,v]) => v.personId === person.id)
        .map(([id, row]) => ({ id, at: row.at, label: row.label }));
    }
    return person;
  }

  async dashboard() {
    const { session, profile } = this.context;
    const data = await this.readCaseData();
    const desk = data.desk || {};
    const stats = this.lookup.stats();
    const reports = data.processVerbals.filter(r => r.createdByKey === actorKey(profile) && r.status === "concept")
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      types, announcements: desk.announcements || [],
      signals: (desk.signals || []).filter(visible),
      opened: session.opened || [], searches: session.searches || [],
      draftCount: reports.length,
      drafts: reports.slice(0, 10).map(({ id, type, title, updatedAt }) => ({ id, type, title, updatedAt })),
      status: stats.lastError ? "Storing" : stats.lastSuccess ? "Bereikbaar" : this.source.configured ? "Nog niet getest" : "Niet ingesteld",
      ...(profile.permissions.canViewAudit ? { events: (desk.events || []).slice(0, 100) } : {})
    };
  }

  async updateDesk(body) {
    const { profile } = this.context;
    if (!profile.permissions.canWriteEntries) fail(403, "Geen schrijfrechten.");
    const manager = profile.permissions.canDeleteEntries;
    const command = body.command;
    if (command !== "signal" && !manager) fail(403, "Geen beheerrechten.");
    const person = command === "signal" ? await this.getPerson(body.personId) : null;
    const message = String(body.message || "").trim();
    if (["signal", "publish"].includes(command) && (!message || message.length > 1000)) fail(400, "Vul 1 tot 1000 tekens in.");
    const base = { id: randomUUID(), at: new Date().toISOString(), actor: profile.name, message };
    await this.mutateCaseData(data => {
      const desk = data.desk;
      if (command === "publish") {
        desk.announcements = [base, ...(desk.announcements || [])].slice(0, 25);
        event(desk, "Mededeling gepubliceerd", base.actor, "");
      } else if (command === "unpublish") {
        desk.announcements = (desk.announcements || []).filter(r => r.id !== body.id);
        event(desk, "Mededeling ingetrokken", base.actor, "");
      } else if (command === "signal") {
        if (!person || !types.includes(body.type)) fail(400, "Controleer de persoon en soort signalering.");
        const until = body.until ? new Date(body.until) : null;
        if (until && !(until.getTime() > Date.now())) fail(400, "Kies een eindtijd in de toekomst.");
        desk.signals ||= [];
        if (desk.signals.some(r => r.personId === person.id && r.type === body.type && visible(r))) fail(409, "Deze signalering is al actief.");
        desk.signals.unshift({ ...base, personId: person.id, name: person.name, type: body.type, until: until?.toISOString() || "" });
        event(desk, body.type + " geplaatst", base.actor, person.id);
      } else if (command === "close") {
        const row = desk.signals?.find(r => visible(r) && r.id === body.id);
        if (!row) fail(404, "Signalering niet actief.");
        row.closedAt = base.at;
        event(desk, row.type + " ingetrokken", base.actor, row.personId);
      } else if (command === "restore") {
        if (!desk.trash || !Object.hasOwn(desk.trash, body.id)) fail(404, "Registratie niet gevonden.");
        const saved = desk.trash[body.id];
        const entries = data.people[saved.personId][saved.type];
        if (entries.some(r => r.id === saved.row.id)) fail(409, "Registratie bestaat al.");
        entries.unshift(saved.row);
        delete desk.trash[body.id];
        event(desk, saved.label + " hersteld", base.actor, saved.personId);
      } else fail(400, "Onbekende actie.");
    });
    return this.dashboard();
  }
}

module.exports = { PilotDesk, partitionRecords, expiry, trackSearch, rememberOpened };
