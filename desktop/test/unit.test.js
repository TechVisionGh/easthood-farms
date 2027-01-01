const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store, MAX_POINTS } = require("../main/store");
const { Api } = require("../main/api");
const { Tracker } = require("../main/tracking");
const { checkWork } = require("../main/alerts");

const crypt = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s).map((b) => b ^ 90), decryptString: (b) => Buffer.from(b.map((x) => x ^ 90)).toString() };
const newStore = (c = crypt) => new Store(fs.mkdtempSync(path.join(os.tmpdir(), "ef-")), c);
const reply = (status, body) => new Response(JSON.stringify(body), { status });
const meFor = (role, extra = {}) => ({
  user: { id: 1, name: "A", role }, kyc: { status: "PENDING" }, location_consent: true, clocked_in: true, policy: { ping_interval_seconds: 120 }, ...extra,
});

test("money is worked out exactly, like the server", async () => {
  const f = await import("../renderer/format.js").catch(() => null) ?? await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(__dirname, "../renderer/format.js"), "utf8"))}`);
  assert.equal(f.cents("19.99"), 1999);
  assert.equal(f.cents("1.005"), 101);
  assert.equal(f.cents(".5"), 50);
  for (const bad of ["", ".", "abc", "1,000", "1e3"]) assert.equal(f.cents(bad), null);
  assert.equal(f.times(f.cents("2.5"), f.cents("45.50")), 11375);
  assert.equal(f.two(-5), "-0.05");
  assert.equal(f.today(new Date("2026-01-05T23:59:59Z")), "2026-01-05");
  assert.equal(f.today(new Date("2026-01-06T00:01:00+02:00")), "2026-01-05");
  assert.deepEqual(f.eggCrates(["200", "120", "60", "30"]), { eggs: 410, crates: 13, loose: 20 });
  assert.deepEqual(f.eggCrates(["0", "", "", ""]), { eggs: 0, crates: 0, loose: 0 });
  assert.equal(f.dailyProductionPercent(410,497), 82.5);
  assert.equal(f.dailyProductionPercent(0,500), 0);
  assert.equal(f.dailyProductionPercent(null,500), null);
  assert.equal(f.dailyProductionPercent(10,0), null);
  for (const [crates, pieces, eggs] of [["", "", 0], ["0", "0", 0], ["3", "", 90], ["2", "15", 75], ["6", "20", 200], ["", "7", 7], ["1", "35", 65], ["33333", "9", 999999]]) assert.equal(f.crateEggs(crates, pieces), eggs);
  for (const [crates, pieces] of [["-1", ""], ["0.5", ""], ["2+15", ""], ["1", "-1"], ["1", "0.1"], ["abc",""], ["33334", ""], ["33333","10"]]) assert.equal(f.crateEggs(crates, pieces), null);
});

test("the token is saved encrypted, survives a restart, and is never written when encryption is missing", () => {
  const s = newStore();
  s.token = "secret-token";
  assert.ok(!fs.readFileSync(path.join(s.dir, "token.bin")).toString().includes("secret-token"));
  assert.equal(new Store(s.dir, crypt).token, "secret-token");
  s.token = null;
  assert.equal(new Store(s.dir, crypt).token, null);
  const plain = newStore({ ...crypt, isEncryptionAvailable: () => false });
  plain.token = "x";
  assert.equal(plain.token, "x");
  assert.deepEqual(fs.readdirSync(plain.dir), []);
});

test("the point queue keeps the newest points", () => {
  const s = newStore();
  s.addPoint({ n: 0 }); s.addPoint({ n: 1 }); s.dropPoints(1);
  assert.deepEqual(s.points, [{ n: 1 }]);
  assert.equal(MAX_POINTS, 2000);
});

test("api: needs https, refuses odd paths, explains errors, and signs out only for the current token", async () => {
  const store = newStore();
  store.token = "one";
  let ended = 0;
  let answer = () => reply(200, { ok: true });
  const make = (baseUrl, allowHttp) => new Api({ baseUrl, store, allowHttp, onUnauthorized: () => ended++, fetcher: (...a) => answer(...a) });
  assert.equal(make("http://farm.example/api/v1/", true).isConfigured, false);
  assert.equal(make("https://CHANGE-ME.example.com/", false).isConfigured, false);
  const api = make("https://farm.example/api/v1/");
  assert.equal(api.url("stock/daily", { date: "2026-01-01" }), "https://farm.example/api/v1/stock/daily/?date=2026-01-01");
  for (const bad of ["../x", "a//b", "a?b", "https://evil"]) assert.throws(() => api.url(bad));
  answer = () => reply(409, { error: "Not enough stock." });
  await assert.rejects(api.call("GET", "me"), /Not enough stock/);
  answer = () => { throw new Error("offline"); };
  await assert.rejects(api.call("GET", "me"), /No connection/);
  answer = () => { store.token = "two"; return reply(401, { error: "Session expired." }); };
  await assert.rejects(api.call("GET", "me"));
  assert.equal(ended, 0);
  answer = () => reply(401, { error: "Session expired." });
  await assert.rejects(api.call("GET", "me"));
  assert.equal(ended, 1);
});

test("tracking runs only during an agreed shift, keeps points offline and sends them later", async () => {
  const store = newStore();
  let online = false;
  const sent = [];
  const api = { call: async (_m, route, o) => { if (!online) throw new Error("offline"); if (route === "location/points") { sent.push(...o.json.points); return { accepted: o.json.points.length, rejected: 0 }; } } };
  let where = { latitude: 5.6, longitude: -0.2, accuracy: 30 };
  const t = new Tracker({ api, store, locate: async () => where });
  t.sync(meFor("CASHIER", { location_consent: false }));
  assert.equal(t.active, false);
  t.sync(meFor("CEO"));
  assert.equal(t.active, false);
  t.sync(meFor("CASHIER"));
  assert.equal(t.active, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.points.length, 1);
  where = { error: "DENIED" };
  await t.tick(); await t.tick();
  assert.deepEqual(store.points.map((p) => p.kind), ["POSITION", "PERMISSION_DENIED"]);
  online = true;
  await t.flush();
  assert.equal(sent.length, 2);
  assert.equal(store.points.length, 0);
  t.sync(meFor("CASHIER", { clocked_in: false }));
  assert.equal(t.active, false);
});

test("alerts speak only when there is more work than last time", async () => {
  const api = (role, rows, kyc = "PENDING") => ({ call: async (_m, route) => route === "me" ? meFor(role, { kyc: { status: kyc } })
    : route === "staff" ? { staff: rows } : route === "stock/requests" ? { requests: rows } : { requests: [] } });
  const two = [{ status: "PENDING" }, { status: "PENDING" }, { status: "APPROVED" }];
  const first = await checkWork(api("CEO", two), {});
  assert.equal(first.text, "2 records are waiting for your approval.");
  assert.equal((await checkWork(api("CEO", two), first.seen)).text, null);
  assert.equal((await checkWork(api("MANAGER", [{ kyc_status: "PENDING" }]), {})).text, "1 cashier KYC is waiting for your review.");
  assert.equal((await checkWork(api("CASHIER", [], "APPROVED"), {})).text, null);
  assert.match((await checkWork(api("CASHIER", [], "APPROVED"), { kyc: "PENDING" })).text, /approved/);
});

test("farm overview distinguishes missing daily records, genuine zeros, and approved production", async () => {
  const { farmOverview } = await import("../renderer/format.js");
  const feeds = { flocks: [{ active: true, birds: 480 }, { active: true, birds: 25 }, { active: false, birds: 99 }],
    daily: [{ recorded: true, eggs: "0.00" }, { recorded: false, eggs: "0.00" }],
    requests: [{ status: "PENDING" }, { status: "APPROVED" }], alerts: [{}],
    staff: [{ on_shift: true, kyc_status: "PENDING" }, { on_shift: false, kyc_status: "APPROVED" }] };
  assert.deepEqual(farmOverview(feeds), { birds: 505, houses: 2, eggs: 0, recorded: 1, dailyFlocks: 2,
    pending: 1, stockAlerts: 1, onShift: 1, staffCount: 2, kycPending: 1 });
  assert.equal(farmOverview({ ...feeds, daily: [{ recorded: false, eggs: "0.00" }] }).eggs, null);
  assert.equal(farmOverview({ ...feeds, daily: [{ recorded: true, eggs: "32.00" }] }).eggs, 32);
  assert.equal(farmOverview({ ...feeds, daily: [] }).eggs, 0);
  assert.equal(farmOverview({}).birds, null);
  assert.equal(farmOverview({}).eggs, null);
  assert.equal(farmOverview({}).stockAlerts, null);
});


test("egg stock carries every 30 pieces into a crate and respects exact ledger counts", async () => {
  const f = await import("../renderer/format.js").catch(() => null) ?? await import(`data:text/javascript,${encodeURIComponent(fs.readFileSync(path.join(__dirname, "../renderer/format.js"), "utf8"))}`);
  const product = { name: "Eggs, Large", unit: "crate" };
  const eggs = f.crateEggs("17", "28") + f.crateEggs("2", "26");
  assert.equal(eggs, 624);
  assert.equal(f.stockQuantity(product, "20.80", eggs), "20 crates 24 pieces");
  assert.equal(f.stockQuantity(product, "19.54"), "19 crates 16 pieces");
  assert.equal(f.stockQuantity(product, "0.18", 6), "0 crates 6 pieces");
  assert.equal(f.stockQuantity(product, "1.00"), "1 crates 0 pieces");
  assert.equal(f.stockQuantity({ name: "Feed", unit: "crate" }, "19.54"), "19.54 crate");
});
