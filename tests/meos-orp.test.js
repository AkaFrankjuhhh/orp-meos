"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createCitizenLookup } = require("../modules/meos-orp-citizens");
const { orpAccess, createOrpStores, OrpMeosStore } = require("../modules/meos-store-orp");

const bsn = "ORP-BSN-00001111";
const fingerprint = "ORP-V-00002222";
const citizen = { firstname: "Test", lastname: "Voorbeeld", date_of_birth: "1998-12-31", bsn, fingerprint, sex: "f", height: 170 };
const example = { apiKey: "test-only" };
const ok = (...rows) => Response.json({ data: rows });

const host = "meos.orpoverheid.nl";
const discordId = "100000000000000001";
const profile = { discordId, portalPersonId: "p1", permissions: { canViewEntries: true } };
const exampleEnv = { ORP_API_KEY: example.apiKey, MEOS_ORP_SEARCH_ALL: "true", MEOS_ORP_DISCORD_IDS: "100000000000000002" };

test("Only linked MEOS readers can search and only exact listed IDs get pilot files", () => {
  const session = { profile };
  const listed = { ...exampleEnv, MEOS_ORP_DISCORD_IDS: "100000000000000002, " + discordId };
  assert.equal(orpAccess(host, session, listed), "pilot");
  assert.equal(orpAccess(host, session, { ...listed, MEOS_ORP_SEARCH_ALL: "false" }), "pilot");
  for (const ids of ["", "*", "9" + discordId, "100000000000000002"]) {
    assert.equal(orpAccess(host, session, { MEOS_ORP_DISCORD_IDS: ids }), "none");
    assert.equal(orpAccess(host, session, { ...exampleEnv, MEOS_ORP_DISCORD_IDS: ids }), "search");
  }
  for (const flag of ["false", "*", "1", "yes", "TRUE"]) {
    assert.equal(orpAccess(host, session, { ...exampleEnv, MEOS_ORP_SEARCH_ALL: flag }), "none");
  }
  for (const env of [exampleEnv, listed]) {
    for (const denied of [null, { publicDemo: true, profile }, { profile: { ...profile, portalPersonId: " " } },
      { profile: { ...profile, discordId: "invalid" } }, { profile: { ...profile, permissions: {} } }]) {
      assert.equal(orpAccess(host, denied, env), "none");
    }
    for (const domain of ["meos2.orpoverheid.nl","meos.orppolitie.nl","meos.orpdefensie.nl","localhost"]) {
      assert.equal(orpAccess(domain, session, env), "none");
    }
  }
});

test("Directory searches share requests, never session history or pilot dossiers", async () => {
  let calls = 0;
  const select = createOrpStores({ env: exampleEnv, fetchImpl: async () => {
    calls++;
    return ok({ ...citizen, records: ["private"], signals: ["private"], notes: ["private"] });
  } });
  const a = { profile: { ...profile, organizationKey: "politie" } };
  const b = { profile: { ...profile, discordId: "100000000000000003", organizationKey: "defensie",
    permissions: { canViewEntries: true, canDeleteEntries: true, canViewAudit: true } } };
  const desk = session => select(host, session, "desk.read").dashboard();
  const search = session => select(host, session, "people.list").listPeople({ query: "Test", field: "name" });
  const [first, second] = await Promise.all([search(a), search(b)]);
  assert.equal(calls, 1);
  first[0].name = "Gewijzigd";
  assert.equal(second[0].name, "Test Voorbeeld");
  assert.equal((await select(host, a, "search").search({ query: fingerprint })).people[0].id, bsn);
  const detail = select(host, a, "people.detail");
  const person = await detail.getPerson(bsn);
  assert.equal(person.id, bsn);
  assert.equal(await detail.getPerson("Test Voorbeeld"), null);
  assert.doesNotMatch(JSON.stringify([first, second, person]), /private|test-only|records|signals|history|notes/);
  assert.deepEqual((await desk(a)).opened, [{ id: bsn, name: "Test Voorbeeld" }]);
  assert.deepEqual(await desk(b), { opened: [], searches: [{ q: "Test", field: "name" }] });
  assert.deepEqual(await desk({ profile: a.profile }), { opened: [], searches: [] });
  assert.equal((await desk(a)).searches[0].q, fingerprint);
  assert.equal(detail.updateDesk, undefined);
  assert.equal(detail.addPersonRecord, undefined);
  for (const action of ["desk.update","notes.add","records.delete","processVerbals.list","processVerbals.add","generalNote.save"]) {
    assert.equal(select(host, b, action), null);
  }
  const snapshot = await select(host, b, "data.snapshot").snapshot();
  assert.equal(snapshot.dataSource.searchOnly, true);
  assert.deepEqual(snapshot.people, []);
  a.searchTimes = Array(35).fill(Date.now());
  await assert.rejects(search(a), { status: 429 });
  assert.equal((await search(b))[0].id, bsn);
  b.profile.permissions.canViewEntries = false;
  assert.equal(select(host, b, "people.list"), null);
});

test("ORP issues only targeted server-side requests, with no extras in the MEOS response", async () => {
  const params = [];
  const store = new OrpMeosStore({ env: { ORP_API_KEY: example.apiKey }, fetchImpl: async (url, opts) => {
    assert.equal(url.origin + url.pathname, "https://portal.oranjestadrp.nl/api/v1/citizens");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer " + example.apiKey);
    assert.ok(opts.signal instanceof AbortSignal);
    params.push([...url.searchParams]);
    return ok({ ...citizen, vehicles: ["private"], discord_id: "private", records: ["private"] });
  } });
  const snapshot = await store.snapshot();
  assert.equal(snapshot.dataSource.capabilities.vehicles, false);
  assert.deepEqual(snapshot.people, []);
  assert.deepEqual(await store.listVehicles(), []);
  assert.deepEqual(await store.listWarrants(), []);
  assert.doesNotMatch(JSON.stringify(snapshot), /test-only/);
  for (const query of ["", "Te", "ORP-", "ORP-V-123", "123", "01-01-1998", "000011111", "ORP-BSN-1x"]) {
    assert.deepEqual(await store.listPeople({ query }), []);
  }
  assert.deepEqual(await store.listPeople({ query: "Test", field: "birthDate" }), []);
  assert.deepEqual(params, []);
  const [person] = await store.listPeople({ query: "  Test  " });
  assert.equal(person.id, bsn);
  assert.equal(person.name, "Test Voorbeeld");
  assert.equal(person.birthDate, "31-12-1998");
  assert.equal(person.gender, "V");
  assert.doesNotMatch(JSON.stringify(person), /private|test-only/);
  assert.deepEqual((await store.search({ query: "orp-v-00002222" })).people, [person]);
  assert.deepEqual(await store.listPeople({ query: "00001111", field: "bsn" }), [person]);
  assert.deepEqual(params, [[["name", "Test"]], [["fingerprint", fingerprint]], [["bsn", bsn]]]);
});

test("ORP allows both exact identifiers, never silently conflates citizens or links by name", async () => {
  const search = createCitizenLookup({ ...example, fetchImpl: async url =>
    url.searchParams.has("bsn") ? ok(citizen) : ok({ ...citizen, bsn: "ORP-BSN-00003333", fingerprint: "ORP-V-00001111" }) });
  assert.deepEqual((await search("00001111")).map(p => p.id), [bsn, "ORP-BSN-00003333"]);
  const same = createCitizenLookup({ ...example, fetchImpl: async () => ok({ ...citizen, fingerprint: "ORP-V-00001111" }) });
  assert.equal((await same("00001111")).length, 1);
  const old = new OrpMeosStore({ env: { ORP_API_KEY: "test" }, fetchImpl: async () => ok({ ...citizen, bsn: null }) });
  assert.equal((await old.listPeople({ query: "Test" }))[0].id, "");
  assert.equal(await old.getPerson("Test Voorbeeld"), null);
  await assert.rejects(old.addPersonNote(fingerprint, { note: "test" }), { status: 404 });
  for (const [rows, status] of [[[citizen, citizen], 409], [[{ ...citizen, bsn: "ORP-BSN-00003333" }], 502],
    [[null], 502], [Array(11).fill(citizen), 502]]) {
    const lookup = createCitizenLookup({ ...example, fetchImpl: async () => ok(...rows) });
    await assert.rejects(lookup(bsn), { status });
  }
});

test("ORP coalesces requests, isolates cached rows, expires quickly and observes Retry-After", async () => {
  let time = 0;
  let calls = 0;
  const search = createCitizenLookup({ ...example, now: () => time, fetchImpl: async () => {
    if (++calls === 2) return new Response("", { status: 429, headers: { "Retry-After": "10" } });
    return ok(citizen);
  } });
  const [first, second] = await Promise.all([search("Test"), search("test")]);
  first[0].name = "Changed";
  assert.deepEqual(await search("Test"), second);
  assert.equal(calls, 1);
  time += 31000;
  await assert.rejects(search("Test"), { status: 429 });
  await assert.rejects(search("Andere"), { status: 429 });
  assert.equal(calls, 2);
  time += 11000;
  assert.deepEqual(await search("Test"), second);
  assert.equal(calls, 3);
});

test("ORP errors cannot log out a user, expose upstream secrets or return demo data", async () => {
  for (const status of [401, 403, 422, 500, 503]) {
    const search = createCitizenLookup({ ...example, fetchImpl: async () => new Response("sensitive info", { status }) });
    await assert.rejects(search("Test"), err => [502, 503].includes(err.status) && !/sensitive|test-only/.test(err.message));
  }
  const offline = createCitizenLookup({ ...example, fetchImpl: async () => { throw new Error("sensitive info"); } });
  await assert.rejects(offline("Test"), err => err.status === 503 && !err.message.includes("sensitive"));
  const disabled = new OrpMeosStore({ env: {} });
  assert.equal((await disabled.sourceHealth()).ok, false);
  await assert.rejects(disabled.listPeople({ query: "Test" }), { status: 503 });
});

test("ORP pilot cases survive reload in an isolated file without changing other MEOS cases", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "meos-orp-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const base = path.join(folder, "cases.json");
  await fs.writeFile(base, "unchanged");
  const opts = { env: { ORP_API_KEY: "test", MEOS_CASE_DATA_PATH: base }, fetchImpl: async url =>
    ok({ ...citizen, bsn: url.searchParams.get("bsn") || bsn }) };
  const store = new OrpMeosStore(opts);
  assert.equal(store.caseRepository, null);
  await store.addPersonNote(bsn, { note: "Pilot" });
  await store.addPersonRecordWithFine(bsn, { note: "Test" }, { amount: 100 });
  const next = new OrpMeosStore(opts);
  const person = await next.getPerson(bsn);
  assert.equal(person.notes[0].note, "Pilot");
  assert.equal(person.fines.length, 1);
  assert.equal(person.records.length, 1);
  assert.deepEqual((await next.getPerson("ORP-BSN-00004444")).notes, []);
  assert.equal(await fs.readFile(base, "utf8"), "unchanged");
  assert.doesNotMatch(await fs.readFile(store.caseDataPath, "utf8"), /Voorbeeld|00002222/);
});
