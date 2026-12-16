"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { OrpMeosStore } = require("../modules/meos-store-orp");
const { partitionRecords, expiry } = require("../modules/meos-desk");
const { createDemoMeosStore } = require("../modules/meos-store-demo");

const bsn = "ORP-BSN-00001111";
function session(id, admin = false) {
  return { profile: { name: "Officer " + id, discordId: String(id), permissions: {
    canWriteEntries: true, canDeleteEntries: admin, canViewAudit: admin
  } } };
}

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "meos-desk-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const calls = [];
  const options = {
    env: { MEOS_CASE_DATA_PATH: path.join(dir, "cases"), ORP_API_KEY: "test" },
    fetchImpl: async url => {
      assert.equal(url.origin + url.pathname, "https://portal.oranjestadrp.nl/api/v1/citizens");
      calls.push(url.search);
      const data = url.searchParams.get("name") === "Carlaa" ? [] : [{ bsn, name: "Carla" }];
      return Response.json({ data }, { headers: { "X-RateLimit-Remaining": "0" } });
    }
  };
  const store = new OrpMeosStore(options);
  const officer = session(1);
  const manager = session(2, true);
  const scope = (actor = officer, action = "desk.read", body, details = {}) => store.scoped(actor, action, details, body);
  const change = (actor, body) => scope(actor, "desk.update", body).updateDesk(body);
  return { store, options, officer, manager, scope, change, calls };
}

test("no generated people or previously persisted demo people on empty launch", async t => {
  const { options } = await setup(t);
  const caseDataPath = options.env.MEOS_CASE_DATA_PATH;
  await fs.writeFile(caseDataPath, JSON.stringify({ demoPeople: [{ id: "legacy" }] }));
  const demo = createDemoMeosStore({ persistCaseData: true, caseDataPath });
  assert.deepEqual((await demo.snapshot()).people, []);
});

test("signals expire, are local, searchable and require a manager to revoke", async t => {
  const { change, scope, officer, manager, store } = await setup(t);
  const body = { command: "signal", personId: bsn, type: "Actief arrestatiebevel", message: "test", actor: "spoof" };
  await assert.rejects(change(officer, { ...body, type: "other" }), { status: 400 });
  await assert.rejects(change(officer, { ...body, until: "2020-01-01" }), { status: 400 });
  const result = await change(officer, body);
  assert.equal(result.signals[0].actor, officer.profile.name);
  assert.equal(result.events, undefined);
  const close = { command: "close", id: result.signals[0].id };
  await assert.rejects(change(officer, close), { status: 403 });
  await assert.rejects(change(officer, body), { status: 409 });
  assert.deepEqual((await scope().listPeople({ query: "Carla" }))[0].alerts, [body.type]);
  assert.equal((await scope().getPerson(bsn)).signals.length, 1);
  assert.equal((await change(manager, close)).signals.length, 0);
  await change(officer, { ...body, type: "Vermist persoon" });
  await store.mutateCaseData(data => { data.desk.signals[0].until = "2021-01-01"; });
  assert.deepEqual((await scope().getPerson(bsn)).signals, []);
  assert.equal((await scope().listPeople({ query: "Carla" }))[0].alerts, undefined);
  await assert.rejects(change(officer, { command: "publish", message: "notice" }), { status: 403 });
  const post = await change(manager, { command: "publish", message: "notice" });
  assert.equal((await scope().dashboard()).announcements[0].message, "notice");
  await change(manager, { command: "unpublish", id: post.announcements[0].id });
  assert.deepEqual((await scope().dashboard()).announcements, []);
});

test("per-session searches, limited typo suggestions, profile audit and real health probes", async t => {
  const { scope, officer, manager, calls } = await setup(t);
  const search = scope(officer, "people.list");
  assert.equal((await search.listPeople({ query: "Carlaa", field: "name" }))[0].suggestion, true);
  assert.deepEqual(calls, ["?name=Carlaa", "?name=Car"]);
  for (let i=0; i<10; i++) await search.listPeople({ query: "abc" + String.fromCharCode(i+97), field: "name" });
  const person = await scope(officer, "people.detail").getPerson(bsn);
  assert.equal(person.history, undefined);
  assert.equal(person.removed, undefined);
  assert.equal(person.archived, undefined);
  assert.equal((await scope().dashboard()).opened.length, 1);
  assert.equal((await scope().dashboard()).searches.length, 10);
  const other = await scope(manager).dashboard();
  assert.equal(other.events[0].personId, bsn);
  assert.deepEqual(other.searches, []);
  assert.deepEqual(other.opened, []);
  const previous = calls.length;
  await scope(manager).sourceHealth();
  const health = await scope(manager).sourceHealth();
  assert.equal(calls.length, previous+2);
  assert.ok(health.diagnostics.lastSuccess);
  assert.equal(health.diagnostics.remaining, 0);
  officer.searchTimes = Array(35).fill(Date.now());
  await assert.rejects(search.listPeople({ query: "Carla" }), { status: 429 });
  assert.equal((await scope(manager).dashboard()).events[0].action, "Zoeklimiet bereikt");
});

test("saved entries are retry-safe, restorable only by management and backed up once per day", async t => {
  const { scope, officer, manager, store, change, options } = await setup(t);
  const add = () => scope(officer, "notes.add", { note: "test" }, { person: bsn }).addPersonNote(bsn, { note: "test" });
  const outcomes = await Promise.allSettled([add(), add()]);
  assert.equal(outcomes.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(outcomes.find(r => r.status === "rejected").reason.status, 409);
  const note = (await scope().getPerson(bsn)).notes[0];
  const deleted = await scope(manager, "notes.delete", {}, { person: bsn }).deletePersonNote(bsn, note.id);
  const restore = { command: "restore", id: deleted.person.removed[0].id };
  await assert.rejects(change(officer, restore), { status: 403 });
  await change(manager, restore);
  assert.equal((await scope().getPerson(bsn)).notes[0].id, note.id);
  const backup = path.join(store.caseDataPath + ".backups", store.backup.lastDay(), "pilot.json");
  const content = await fs.readFile(backup, "utf8");
  assert.equal(JSON.parse(content).people[bsn].notes[0].id, note.id);
  await new OrpMeosStore(options).backup();
  assert.equal(await fs.readFile(backup, "utf8"), content);
});

test("one calendar month ends at the final day of shorter months, custodial recidivism extends it", () => {
  const record = date => ({ createdAt: date + "T12:00:00Z", calculatedTotals: { jailMonths: 1 } });
  assert.equal(new Date(expiry(record("2024-01-31").createdAt)).toISOString(), "2024-02-29T12:00:00.000Z");
  const a = record("2025-01-31"), b = record("2025-02-27"), c = record("2024-12-01");
  const now = Date.parse("2025-03-01T10:00Z");
  assert.deepEqual(partitionRecords([a, b, c], now), { active: [b, a], archived: [c] });
  assert.deepEqual(partitionRecords([a], now).active, []);
});

test("drafts private, co-officers are not authors, finalized report checksums and immutable status", async t => {
  const { scope, manager } = await setup(t);
  const createdByKey = "discord:1";
  const draft = { createdByKey, createdBy: { name: "Officer 1" }, date: "2026-01-01", type: "bevindingen",
    participants: [{ role: "Getuige", name: "A" }, { role: "Medeverbalisant", name: "B" }, { role: "other", name: "bad" }], summary: "Example" };
  const { processVerbal: row } = await scope().addProcessVerbal(draft);
  assert.equal((await scope().dashboard()).draftCount, 1);
  assert.equal((await scope(manager).dashboard()).draftCount, 0);
  await assert.rejects(scope(manager).updateProcessVerbal(row.id, draft, { actorKey: "discord:2", includeAll: true }), { status: 403 });
  await scope().updateProcessVerbal(row.id, { ...draft, status: "definitief" }, { actorKey: createdByKey });
  const [saved] = await scope().listProcessVerbals({ actorKey: createdByKey });
  assert.equal(saved.participants.length, 2);
  assert.match(saved.document, /Medeverbalisant: B/);
  assert.equal(saved.signatureValid, true);
  const { normalizeProcessVerbal } = require("../modules/meos-process-verbals");
  assert.equal(normalizeProcessVerbal({ ...saved, document: "Gewijzigd" }).signatureValid, false);
  assert.equal((await scope().dashboard()).draftCount, 0);
  await assert.rejects(scope().updateProcessVerbal(row.id, draft, { actorKey: createdByKey }), { status: 409 });
});

test("optional fresh PostgreSQL pilot migrates once and serializes writes", { skip: !process.env.TEST_MEOS_PG }, async t => {
  const { store, options } = await setup(t);
  await store.saveGeneralNote("discord:1", "original");
  options.env.MEOS_ORP_DATABASE_URL = process.env.TEST_MEOS_PG;
  const pgStore = new OrpMeosStore(options);
  t.after(() => pgStore.database.close());
  assert.equal((await pgStore.getGeneralNote("discord:1")).note, "original");
  await Promise.all([pgStore.saveGeneralNote("discord:1", "updated"), pgStore.saveGeneralNote("discord:2", "second")]);
  assert.equal((await pgStore.getGeneralNote("discord:2")).note, "second");
  assert.equal((await pgStore.getGeneralNote("discord:1")).note, "updated");
  assert.equal((await store.getGeneralNote("discord:1")).note, "original");
});
