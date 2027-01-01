// The ported test suite. Runs the real handlers over HTTP against real MySQL, with a fake payment
// provider, captured email and in-memory photo storage. One file, so the tests run serially against one
// database. Covers the same ground as the old Deno suite: auth, roles, KYC and encryption, consent,
// shifts and location, cash, MoMo code and claim, webhooks, stock, flocks, credit, expenses, resets,
// settings and the database lockdown.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { closePool, db } from "../db/sql.js";
import {
  api, closeServer, credited, emails, fakeProvider, kycForm, makePerson, newSale, PASSWORD, readyCashier,
  resetDatabase, signedWebhook, stockedProduct, WEBHOOK_SECRET,
} from "./helpers.js";

beforeEach(() => resetDatabase());
after(async () => { closeServer(); await closePool(); });

// Dates for entries must be within the last 31 days, so tests use dates relative to today.
const recentDate = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- auth

test("login succeeds, the role must match, and repeated failures lock out", async () => {
  await makePerson("CASHIER", { username: "ama" });
  const ok = await api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "CASHIER" } });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  const wrongRole = await api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "MANAGER" } });
  assert.equal(wrongRole.status, 401);
  for (let i = 0; i < 5; i++) await api("POST", "auth/login", { json: { username: "ama", password: "nope", role: "CASHIER" } });
  const locked = await api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "CASHIER" } });
  assert.equal(locked.status, 429);
});

test("an unknown username is refused without revealing that it does not exist", async () => {
  const r = await api("POST", "auth/login", { json: { username: "ghost", password: "whatever", role: "CASHIER" } });
  assert.equal(r.status, 401);
});

// ---------------------------------------------------------------- KYC and encryption

test("KYC is stored encrypted, reviewed by the manager, and the full ID is revealed only on request and logged", async () => {
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  const submit = await api("POST", "kyc", { token: cashier.token, form: kycForm() });
  assert.equal(submit.status, 200, submit.text);
  assert.equal(submit.body.kyc.status, "PENDING");
  // The raw ID number is never stored in the clear.
  const [row] = await db()`select id_number_encrypted, id_number_last4, status from farm.kyc_profiles where employee_id = ${cashier.id}`;
  assert.ok(row.id_number_encrypted.startsWith("v1."));
  assert.ok(!row.id_number_encrypted.includes("123456789"));
  assert.equal(row.id_number_last4, "89-0");
  // The manager approves and can reveal the decrypted number.
  const decide = await api("POST", `staff/${cashier.id}/kyc/decision`, { token: manager.token, json: { decision: "approve", note: "" } });
  assert.equal(decide.body.status, "APPROVED");
  const reveal = await api("POST", `staff/${cashier.id}/kyc/reveal-id`, { token: manager.token });
  assert.equal(reveal.body.id_number, "GHA-123456789-0");
  const [audit] = await db()`select 1 as x from farm.audit_events where action = 'kyc.id_number_revealed'`;
  assert.ok(audit);
  // The ID photo is served to the supervisor.
  const photo = await api("GET", `staff/${cashier.id}/kyc/id`, { token: manager.token });
  assert.equal(photo.status, 200);
  assert.match(photo.res.headers.get("content-type"), /image\/jpeg/);
});

test("KYC oversized photos and invalid review decisions return useful errors", async () => {
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  const form = kycForm();
  form.set("id_front", new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/jpeg" }), "large.jpg");
  const oversized = await api("POST", "kyc", { token: cashier.token, form });
  assert.equal(oversized.status, 413);
  assert.match(oversized.body.error, /5 MB/);
  assert.equal((await api("POST", "kyc", { token: cashier.token, form: kycForm() })).status, 200);
  const invalid = await api("POST", `staff/${cashier.id}/kyc/decision`, { token: manager.token, json: { decision: "unknown", note: "test" } });
  assert.equal(invalid.status, 400);
  const [row] = await db()`select status from farm.kyc_profiles where employee_id = ${cashier.id}`;
  assert.equal(row.status, "PENDING");
});

test("a manager cannot review a cashier who is not theirs", async () => {
  const mineMgr = await makePerson("MANAGER");
  const otherMgr = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: mineMgr.id });
  await api("POST", "kyc", { token: cashier.token, form: kycForm() });
  const r = await api("POST", `staff/${cashier.id}/kyc/decision`, { token: otherMgr.token, json: { decision: "approve" } });
  assert.equal(r.status, 404);
});

// ---------------------------------------------------------------- consent and shifts

test("clock in needs neither KYC nor location; clock out is blocked while a sale is open", async () => {
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  let r = await api("POST", "shift/clock-in", { token: cashier.token, json: {} });
  assert.equal(r.body.kyc.status, "NOT_SUBMITTED");
  assert.equal(r.body.policy.require_kyc, false);
  assert.equal(r.status, 200);
  assert.equal(r.body.policy.require_location, false);
  assert.equal(r.body.clocked_in, true);
  // Open a sale, then clock-out is refused.
  const product_id = await stockedProduct("10.00");
  assert.equal((await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "1" }] } })).status, 201);
  r = await api("POST", "shift/clock-out", { token: cashier.token, json: {} });
  assert.match(r.body.error, /open sales/i);
});

test("only one open shift per cashier", async () => {
  const { cashier } = await readyCashier();
  const r = await db()`select count(*) as n from farm.work_sessions where employee_id = ${cashier.id} and clock_out_at is null`;
  assert.equal(Number(r[0].n), 1);
  await assert.rejects(db()`insert into farm.work_sessions (employee_id) values (${cashier.id})`);
});

test("legacy location uploads are discarded and the batch is capped", async () => {
  const { cashier } = await readyCashier();
  const point = { kind: "POSITION", latitude: 5.6, longitude: -0.2, accuracy: 20, recorded_at_ms: Date.now() };
  let r = await api("POST", "location/points", { token: cashier.token, json: { points: [point] } });
  assert.equal(r.body.accepted, 0);
  assert.equal(r.body.rejected, 1);
  r = await api("POST", "location/points", { token: cashier.token, json: { points: Array(101).fill(point) } });
  assert.equal(r.status, 400);
  // A manager with no consent gets everything rejected rather than stored.
  const m = await makePerson("MANAGER");
  r = await api("POST", "location/points", { token: m.token, json: { points: [point] } });
  assert.equal(r.body.accepted, 0);
  assert.equal(r.body.rejected, 1);
});

// ---------------------------------------------------------------- cash

test("cash: exact payment pays the sale, change is not revenue, and too little is refused", async () => {
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("45.50");
  const sale = (await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "2" }] } })).body;
  assert.equal(sale.total, "91.00");
  let r = await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "50" } });
  assert.match(r.body.error, /less than/i);
  r = await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "100" } });
  assert.equal(r.body.status, "PAID");
  const pay = r.body.payments[0];
  assert.equal(pay.amount, "91.00");
  assert.equal(pay.change_given, "9.00");
});

// ---------------------------------------------------------------- MoMo code + webhook

test("MoMo code: a reference is created, a credited webhook pays the sale, and a wrong code is unmatched", async () => {
  fakeProvider();
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const start = await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  const code = start.body.payments.find((p) => p.method === "MOMO_REFERENCE").code;
  assert.ok(code);
  assert.equal(start.body.status, "OPEN");
  // Wrong code first -> unmatched, nothing credited.
  let res = await signedWebhook(credited("WRONGCODE", { amount: 10 }));
  assert.equal(res.status, 200);
  let after = await api("GET", `sales/${sale.id}`, { token: cashier.token });
  assert.equal(after.body.status, "OPEN");
  // Right code -> paid.
  res = await signedWebhook(credited(code, { amount: 10 }));
  assert.equal(res.status, 200);
  after = await api("GET", `sales/${sale.id}`, { token: cashier.token });
  assert.equal(after.body.status, "PAID");
  const [un] = await db()`select 1 as x from farm.unmatched_provider_payments where reason = 'REFERENCE_MISMATCH'`;
  assert.ok(un);
});

test("a duplicate webhook delivery credits only once, and a second code event for a paid sale is unmatched", async () => {
  fakeProvider();
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const code = (await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token })).body.payments.find((p) => p.method === "MOMO_REFERENCE").code;
  const event = credited(code, { amount: 10 });
  await signedWebhook(event);
  await signedWebhook(event); // same delivery id -> ignored
  const paid = await db()`select count(*) as n from farm.payments where sale_id = ${sale.id} and status = 'SUCCESSFUL'`;
  assert.equal(Number(paid[0].n), 1);
  // A different delivery crediting the same code after the sale is paid is recorded as a late credit.
  await signedWebhook(credited(code, { amount: 10 }));
  const [late] = await db()`select 1 as x from farm.unmatched_provider_payments where reason = 'LATE_CREDIT'`;
  assert.ok(late);
});

test("simultaneous duplicate deliveries still credit only once", async () => {
  fakeProvider();
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const code = (await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token })).body.payments.find((p) => p.method === "MOMO_REFERENCE").code;
  const event = credited(code, { amount: 10 });
  await Promise.all([signedWebhook(event), signedWebhook(event), signedWebhook(event)]);
  const paid = await db()`select count(*) as n from farm.payments where sale_id = ${sale.id} and status = 'SUCCESSFUL'`;
  assert.equal(Number(paid[0].n), 1);
});

test("a credited webhook with the wrong amount fails the payment and is recorded as unmatched", async () => {
  fakeProvider();
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const code = (await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token })).body.payments.find((p) => p.method === "MOMO_REFERENCE").code;
  await signedWebhook(credited(code, { amount: 99 }));
  const after = await api("GET", `sales/${sale.id}`, { token: cashier.token });
  assert.notEqual(after.body.status, "PAID");
  const [un] = await db()`select 1 as x from farm.unmatched_provider_payments where reason = 'AMOUNT_MISMATCH'`;
  assert.ok(un);
});

test("webhook signatures: valid passes, bad/stale/missing/tampered are refused", async () => {
  const ok = await signedWebhook({ id: "d1", event: "ping", data: {} });
  assert.equal(ok.status, 200);
  const badSecret = await signedWebhook({ id: "d2", event: "ping", data: {} }, { secret: "wrong" });
  assert.equal(badSecret.status, 401);
  const stale = await signedWebhook({ id: "d3", event: "ping", data: {} }, { timestamp: Math.floor(Date.now() / 1000) - 10_000 });
  assert.equal(stale.status, 401);
  const missing = await signedWebhook({ id: "d4", event: "ping", data: {} }, { omitSignature: true });
  assert.equal(missing.status, 401);
  const tampered = await signedWebhook({ id: "d5", event: "payment.credited", data: { amount: 10 } }, { tamper: true });
  assert.equal(tampered.status, 401);
});

test("payment.received with no code is never credited, only recorded as unmatched", async () => {
  const e = credited("");
  await signedWebhook({ ...e, event: "payment.received", data: { ...e.data, reference: null } });
  const [un] = await db()`select 1 as x from farm.unmatched_provider_payments where reason = 'RECEIVED_NO_CODE'`;
  assert.ok(un);
});

// ---------------------------------------------------------------- MoMo manual claim

test("MoMo claim: a verified payment pays the sale, and a reused transaction id is refused", async () => {
  fakeProvider({ claim: (b) => ({ status: 200, body: { claimed: true, payment: { id: "p1", amount: b.amount, currency: "GHS", transaction_id: b.transaction_id, reference: null } } }) });
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } });
  assert.equal(r.body.status, "PAID", r.text);
  // The same transaction id cannot be used again on a new sale.
  const sale2 = await newSale(cashier.token, "10.00");
  const dup = await api("POST", `sales/${sale2.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } });
  assert.equal(dup.status, 409);
});

test("MoMo claim refusals are shown to the cashier and nothing is credited", async () => {
  const reasons = { 7770001: "already_claimed", 7770002: "amount_mismatch", 7770003: "on_hold" };
  fakeProvider({ claim: (b) => ({ status: 200, body: { claimed: false, reason: reasons[b.transaction_id] ?? "not_found" } }) });
  const { cashier } = await readyCashier();
  for (const [txn, reason] of Object.entries(reasons)) {
    const sale = await newSale(cashier.token, "10.00");
    const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: txn } });
    assert.equal(r.status, 409, reason);
    const after = await api("GET", `sales/${sale.id}`, { token: cashier.token });
    assert.notEqual(after.body.status, "PAID");
  }
});

test("a provider outage during a claim leaves the payment pending, not paid", async () => {
  fakeProvider({ claim: () => "outage" });
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10.00");
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680009" } });
  assert.equal(r.status, 502);
  const [p] = await db()`select status from farm.payments where sale_id = ${sale.id}`;
  assert.equal(p.status, "PENDING");
});

// ---------------------------------------------------------------- stock

test("stock is not sellable until the CEO approves it; a manager's older pending record still waits for the CEO", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const { cashier } = await readyCashier(manager);
  const prod = (await api("POST", "products", { token: ceo.token, json: { name: "Maize", unit: "bag", price: "120" } })).body.id;
  // Sent before managers stopped recording stock by hand: it stays pending until the CEO decides.
  const [{ id: reqId }] = await db()`insert into farm.stock_requests (product_id, kind, quantity, submitted_by) values (${prod}, 'RECEIVE', '50.00', ${manager.id}) returning id`;
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === prod).available;
  assert.equal(await available(), "0.00");
  assert.equal((await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id: prod, quantity: "1" }] } })).status, 409);
  assert.equal((await api("POST", `stock/requests/${reqId}/approve`, { token: manager.token, json: {} })).status, 403);
  assert.equal((await api("POST", `stock/requests/${reqId}/reject`, { token: manager.token, json: { note: "test" } })).status, 403);
  assert.equal((await api("POST", `stock/requests/${reqId}/approve`, { token: ceo.token, json: {} })).status, 200);
  assert.equal(await available(), "50.00");
  assert.equal((await api("POST", `stock/requests/${reqId}/approve`, { token: ceo.token, json: {} })).status, 409);
  assert.equal(await available(), "50.00");
});

test("only the CEO records stock by hand: managers and cashiers cannot, and managers cannot set prices", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER");
  const prod = (await api("POST", "products", { token: ceo.token, json: { name: "Maize", unit: "bag", price: "120" } })).body.id;
  assert.equal((await api("POST", "stock/requests", { token: manager.token, json: { product_id: prod, kind: "RECEIVE", quantity: "50" } })).status, 403);
  assert.equal((await api("POST", "stock/production", { token: manager.token, json: { date: recentDate(), lines: [{ product_id: prod, received: "50" }] } })).status, 403);
  assert.equal((await api("POST", "products", { token: manager.token, json: { name: "X", unit: "bag", price: "1" } })).status, 403);
  assert.equal((await api("POST", "stock/requests", { token: cashier.token, json: { product_id: prod, kind: "RECEIVE", quantity: "5" } })).status, 403);
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "RECEIVE", quantity: "50" } })).status, 201);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === prod).available, "50.00");
});

test("the CEO's daily stock record of receipts and losses takes effect at once", async () => {
  const ceo = await makePerson("CEO");
  const prod = (await api("POST", "products", { token: ceo.token, json: { name: "Maize", unit: "bag", price: "120" } })).body.id;
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "RECEIVE", quantity: "30" } });
  const submitted = await api("POST", "stock/production", { token: ceo.token, json: { date: recentDate(), note: "Counted and damaged", lines: [{ product_id: prod, received: "50", written_off: "20" }] } });
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.count, 2);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === prod).available, "60.00");
});

test("write-offs need a reason and cannot exceed stock", async () => {
  const ceo = await makePerson("CEO");
  const prod = (await api("POST", "products", { token: ceo.token, json: { name: "Maize", unit: "bag", price: "120" } })).body.id;
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "RECEIVE", quantity: "20" } })).status, 201);
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "WRITE_OFF", quantity: "5" } })).status, 400);
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "WRITE_OFF", quantity: "100", note: "spoiled" } })).status, 409);
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === prod).available;
  assert.equal(await available(), "20.00");
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: prod, kind: "WRITE_OFF", quantity: "5", note: "spoiled" } })).status, 201);
  assert.equal(await available(), "15.00");
});

test("the production manager records the day's eggs once; when the CEO approves, the eggs go into stock", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const tag = Math.random().toString(36).slice(2, 7);
  const mk = async (name, unit) => (await api("POST", "products", { token: ceo.token, json: { name: `${name} ${tag}`, unit, price: "60" } })).body.id;
  const large = await mk("Eggs, Large", "crate"), medium = await mk("Eggs, Medium", "tray"), small = await mk("Eggs, Small", "piece"), xl = await mk("Eggs, Extra large", "crate");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: `Layers ${tag}`, birds: "500", placed_date: "2026-01-01" } })).body.id;
  const date = recentDate(1);
  const rec = await api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: flock, deaths: "1", eggs_large: "45", eggs_medium: "60", eggs_small: "10", eggs_cracked: "5" }] } });
  assert.equal(rec.status, 201);
  const available = async (id) => (await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === id).available;
  assert.equal(await available(large), "0.00", "nothing is sellable before the CEO approves");
  const pending = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find(r => r.status === "PENDING" && r.flock_id === flock);
  assert.ok(pending);
  const reqId = pending.id;
  assert.equal(pending.opening_birds, 500);
  assert.equal(pending.available_before_record, 500);
  assert.equal(pending.closing_birds, 499);
  assert.equal(pending.mortality_rate, 0.2);
  assert.equal(pending.production_rate, 24);
  assert.equal(pending.eggs, "120.00");
  const ok = await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: {} });
  assert.equal(ok.status, 200);
  assert.equal(await available(large), "1.50", "45 large eggs are one and a half crates");
  assert.equal(await available(medium), "2.00", "60 medium eggs are two trays");
  assert.equal(await available(small), "10.00", "small eggs sold one by one");
  assert.equal(await available(xl), "0.00", "extra large is never mistaken for large");
  assert.match(ok.body.message, /Added to stock/);
  const approved = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find(r => r.id === reqId);
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.closing_birds, 499, "approved mortality must not be subtracted twice");
  assert.equal(approved.production_rate, 24);
  // The stock entries are dated the day of the record and say where they came from.
  const [m] = await db()`select effective_date, note from farm.stock_movements where product_id = ${large}`;
  assert.equal(new Date(m.effective_date).toISOString().slice(0, 10), date);
  assert.match(m.note, /daily record of Layers/);
  // Approving twice does not add the eggs twice.
  assert.equal((await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: {} })).status, 409);
  assert.equal(await available(large), "1.50");
});

test("a rejected egg record adds nothing; the CEO's own record adds at once; a size with no product is reported", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const tag = Math.random().toString(36).slice(2, 7);
  const large = (await api("POST", "products", { token: ceo.token, json: { name: `Eggs, Large ${tag}`, unit: "crate", price: "60" } })).body.id;
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: `Pullets ${tag}`, birds: "300", placed_date: "2026-01-01" } })).body.id;
  await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(3), lines: [{ flock_id: flock, eggs_large: "30" }] } });
  const pending = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.filter(r => r.status === "PENDING");
  for (const r of pending) assert.equal((await api("POST", `flocks/requests/${r.id}/reject`, { token: ceo.token, json: { note: "Recount" } })).status, 200);
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === large).available;
  assert.equal(await available(), "0.00");
  assert.equal((await api("POST", "flocks/record", { token: ceo.token, json: { date: recentDate(2), lines: [{ flock_id: flock, eggs_large: "60", eggs_medium: "30" }] } })).status, 201);
  assert.equal(await available(), "2.00", "the CEO's own record goes into stock straight away");
  const audits = await db()`select detail from farm.audit_events where action = 'stock.from_eggs'`;
  assert.ok(audits.length >= 1, "each stock entry from eggs is recorded in the audit log");
});

test("approved eggs wait for products, recover exactly once, and exclude cracked eggs", async () => {
  const ceo = await makePerson("CEO"), manager = await makePerson("MANAGER");
  const { cashier } = await readyCashier(manager);
  const flock = (await api("POST","flocks",{token:ceo.token,json:{name:"Late product layers",birds:"300",placed_date:"2026-01-01"}})).body.id;
  const date=recentDate(1);
  const submitted=await api("POST","flocks/record",{token:manager.token,json:{date,lines:[{flock_id:flock,eggs_large:"75",eggs_medium:"60",eggs_cracked:"7"}]}});
  assert.equal(submitted.status,201,submitted.text);
  const entry=(await api("GET","flocks/requests",{token:ceo.token})).body.requests.find(r=>r.flock_id===flock);
  const approved=await api("POST",`flocks/requests/${entry.id}/approve`,{token:ceo.token,json:{}});
  assert.equal(approved.status,200,approved.text);
  assert.match(approved.body.message,/automatically/);
  const create=async(name,unit)=>{const r=await api("POST","products",{token:ceo.token,json:{name,unit,price:"60"}});assert.equal(r.status,201,r.text);return r.body.id;};
  const large=await create("Large eggs","crate"), medium=await create("Medium eggs","piece"), cracked=await create("Cracked eggs","piece");
  const avail=async(token,id)=>(await api("GET","products",{token})).body.products.find(p=>p.id===id)?.available;
  assert.equal(await avail(cashier.token,large),"2.50");
  assert.equal(await avail(manager.token,medium),"60.00");
  assert.equal(await avail(ceo.token,cracked),"0.00");
  assert.equal((await api("POST",`products/${large}`,{token:ceo.token,json:{price:"65"}})).status,200);
  const {reconcileApprovedEggStock}=await import("../lib/stock.js");
  await Promise.all([reconcileApprovedEggStock(db()),reconcileApprovedEggStock(db())]);
  assert.equal(await avail(cashier.token,large),"2.50");
  const receipts=await db()`select effective_date from farm.stock_movements where product_id=${large}`;
  assert.equal(receipts.length,1);
  assert.equal(new Date(receipts[0].effective_date).toISOString().slice(0,10),date);
});

test("whole egg balances sum individual stock movements without decimal crate drift", async () => {
  const ceo=await makePerson("CEO"), manager=await makePerson("MANAGER");
  const large=(await api("POST","products",{token:ceo.token,json:{name:"Large eggs",unit:"crate",price:"60"}})).body.id;
  const flock=(await api("POST","flocks",{token:ceo.token,json:{name:"Tiny egg receipts",birds:"300",placed_date:"2026-01-01"}})).body.id;
  for(let days=6; days>=1; days--){
    const date=recentDate(days);
    assert.equal((await api("POST","flocks/record",{token:manager.token,json:{date,lines:[{flock_id:flock,eggs_large:"1"}]}})).status,201);
    const record=(await api("GET","flocks/requests",{token:ceo.token})).body.requests.find(r=>r.flock_id===flock && r.record_date===date);
    assert.equal((await api("POST",`flocks/requests/${record.id}/approve`,{token:ceo.token,json:{}})).status,200);
  }
  const product=(await api("GET","products",{token:ceo.token})).body.products.find(p=>p.id===large);
  assert.equal(product.available,"0.18");
  assert.equal(product.available_eggs,6);
  const daily=(await api("GET",`stock/daily?date=${recentDate(1)}`,{token:ceo.token})).body;
  const line=daily.products.find(p=>p.id===large);
  assert.equal(line.opening_eggs,5); assert.equal(line.closing_eggs,6);
});

test("legacy recovery leaves manually received stock alone", async () => {
  const ceo=await makePerson("CEO"), manager=await makePerson("MANAGER");
  const flock=(await api("POST","flocks",{token:ceo.token,json:{name:"Legacy layers",birds:"300",placed_date:"2026-01-01"}})).body.id;
  const date=recentDate(1);
  await api("POST","flocks/record",{token:manager.token,json:{date,lines:[{flock_id:flock,eggs_large:"90",eggs_small:"30"}]}});
  const entry=(await api("GET","flocks/requests",{token:ceo.token})).body.requests.find(r=>r.flock_id===flock);
  assert.equal((await api("POST",`flocks/requests/${entry.id}/approve`,{token:ceo.token,json:{}})).status,200);
  // Direct SQL simulates products created before this fix was deployed.
  const [large]=await db()`insert into farm.products(name,unit,price) values ('Large eggs','crate',60) returning id`;
  const [small]=await db()`insert into farm.products(name,unit,price) values ('Small eggs','crate',50) returning id`;
  assert.equal((await api("POST","stock/requests",{token:ceo.token,json:{product_id:small.id,kind:"RECEIVE",quantity:"1",date}})).status,201);
  const {reconcileApprovedEggStock}=await import("../lib/stock.js");
  const recovered=await reconcileApprovedEggStock(db());
  assert.equal(recovered.added.find(x=>x.size==="large")?.quantity,"3.00");
  assert.ok(recovered.blocked.some(x=>x.size==="small"));
  const products=(await api("GET","products",{token:ceo.token})).body.products;
  assert.equal(products.find(p=>p.id===small.id).available,"1.00");
  assert.equal(products.find(p=>p.id===large.id).available,"3.00");
});

test("selling takes stock off, you cannot oversell, and cancelling returns it once", async () => {
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("10.00", "Eggs small", "3");
  const sale = (await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "3" }] } })).body;
  // Now empty; a new sale for 1 is refused.
  const over = await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "1" }] } });
  assert.equal(over.status, 409);
  // Cancel returns stock, once.
  await api("POST", `sales/${sale.id}/cancel`, { token: cashier.token });
  const [onHand] = await db()`select coalesce(sum(delta),0) as n from farm.stock_movements where product_id = ${product_id}`;
  assert.equal(Number(onHand.n), 3);
});

test("two cashiers racing for the last stock: only one wins", async () => {
  const manager = await makePerson("MANAGER");
  const a = (await readyCashier(manager)).cashier;
  const b = (await readyCashier(manager)).cashier;
  const product_id = await stockedProduct("10.00", "Last item", "1");
  const [r1, r2] = await Promise.all([
    api("POST", "sales", { token: a.token, json: { items: [{ product_id, quantity: "1" }] } }),
    api("POST", "sales", { token: b.token, json: { items: [{ product_id, quantity: "1" }] } }),
  ]);
  const wins = [r1, r2].filter((r) => r.status === 201).length;
  assert.equal(wins, 1);
});

test("the stock ledger cannot be edited or deleted", async () => {
  const product_id = await stockedProduct("10.00", "Ledger test", "5");
  await assert.rejects(db()`update farm.stock_movements set delta = 99 where product_id = ${product_id}`, /ledger/i);
  await assert.rejects(db()`delete from farm.stock_movements where product_id = ${product_id}`, /ledger/i);
});

// ---------------------------------------------------------------- flocks

test("flocks: placement, a manager's daily record, CEO correction, and the count cannot go below zero", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "House 1", birds: "100", placed_date: "2026-01-01" } })).body.id;
  assert.ok(flock);
  const rec = await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(2), lines: [{ flock_id: flock, deaths: "3", eggs: "80" }] } });
  assert.equal(rec.status, 201);
  // Not approved yet: still 100 birds.
  let flocks = (await api("GET", "flocks", { token: ceo.token })).body.flocks;
  assert.equal(flocks[0].birds, 100);
  const reqId = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests[0].id;
  // CEO corrects deaths to 5.
  await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: { deaths: "5" } });
  flocks = (await api("GET", "flocks", { token: ceo.token })).body.flocks;
  assert.equal(flocks[0].birds, 95);
  // A record that would drop below zero is refused at approval.
  const big = (await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(1), lines: [{ flock_id: flock, sold: "1000" }] } })).body;
  const reqId2 = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((r) => r.status === "PENDING").id;
  const bad = await api("POST", `flocks/requests/${reqId2}/approve`, { token: ceo.token, json: {} });
  assert.equal(bad.status, 409);
});

test("General Manager can remove a mistaken flock with an audit history and reuse the name", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const date = recentDate(1);
  const id = (await api("POST", "flocks", { token: ceo.token, json: { name: "Test flock", birds: "100", placed_date: date } })).body.id;
  const submitted = await api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: id, eggs_large: "80" }] } });
  assert.equal(submitted.status, 201);
  assert.equal((await api("POST", `flocks/${id}`, { token: manager.token, json: { remove: true, reason: "test" } })).status, 403);
  assert.equal((await api("POST", `flocks/${id}`, { token: ceo.token, json: { remove: true } })).status, 400);
  assert.equal((await api("POST", `flocks/${id}`, { token: ceo.token, json: { remove: true, reason: "test" } })).status, 200);
  assert.equal((await api("GET", "flocks", { token: ceo.token })).body.flocks.length, 0);
  assert.equal((await api("GET", "flocks/requests", { token: ceo.token })).body.requests.length, 0);
  assert.equal((await api("GET", `flocks/daily?date=${date}`, { token: ceo.token })).body.flocks.length, 0);
  const [archived] = await db()`select removed_name, removed_reason, is_active from farm.flocks where id = ${id}`;
  assert.equal(archived.removed_name, "Test flock");
  assert.equal(archived.removed_reason, "test");
  assert.equal(Number(archived.is_active), 0);
  assert.equal((await api("POST", "flocks", { token: ceo.token, json: { name: "Test flock", birds: "25", placed_date: date } })).status, 201);
});

test("one live flock record per flock per day", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "House 1", birds: "100", placed_date: "2026-01-01" } })).body.id;
  await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(2), lines: [{ flock_id: flock, deaths: "1" }] } });
  const again = await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(2), lines: [{ flock_id: flock, deaths: "1" }] } });
  assert.equal(again.status, 409);
});

test("feed: a manager records feed and the feed-conversion ratio is worked out from birds and eggs", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "House 7", birds: "1000", placed_date: "2026-01-01" } })).body.id;
  // Twenty crates of eggs on record, approved.
  await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(2), lines: [{ flock_id: flock, eggs: "600" }] } });
  const reqId = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests[0].id;
  await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: {} });
  // Manager records feed on two days: 120 + 30 = 150 kg.
  const first = await api("POST", `flocks/${flock}/feed`, { token: manager.token, json: { kg: "120", record_date: recentDate(2) } });
  assert.equal(first.status, 201);
  await api("POST", `flocks/${flock}/feed`, { token: manager.token, json: { kg: "30", record_date: recentDate(1) } });
  const feed = (await api("GET", `flocks/${flock}/feed`, { token: ceo.token })).body;
  assert.equal(feed.total_kg, "150.00");
  assert.equal(feed.eggs_crates, "20.00");
  assert.equal(feed.kg_per_bird, "0.15"); // 150 kg / 1000 birds
  assert.equal(feed.kg_per_crate, "7.50"); // 150 kg / 20 crates
  assert.equal(feed.entries.length, 2);
  // Feed given must be a positive number.
  const bad = await api("POST", `flocks/${flock}/feed`, { token: manager.token, json: { kg: "0" } });
  assert.equal(bad.status, 400);
});

test("eggs recorded by grade sum to the total and give the flock's production rate", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "House G", birds: "100", placed_date: "2026-01-01" } })).body.id;
  const date = recentDate(1);
  await api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: flock, eggs_large: "40", eggs_medium: "30", eggs_small: "20", eggs_cracked: "10" }] } });
  const reqId = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((r) => r.status === "PENDING").id;
  await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: {} });
  const day = (await api("GET", `flocks/daily?date=${date}`, { token: ceo.token })).body.flocks.find((f) => f.id === flock);
  assert.equal(day.eggs_large, "40.00");
  assert.equal(day.eggs_cracked, "10.00");
  assert.equal(day.eggs, "100.00"); // 40 + 30 + 20 + 10
  assert.equal(day.production_rate, "100"); // 100 eggs across 100 birds
});

test("separate flock submissions preserve their own grades and available-bird production rates", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const create = async (name, birds) => (await api("POST", "flocks", { token: ceo.token, json: { name, birds, placed_date: "2026-01-01" } })).body.id;
  const a = await create("Batch A", "500"), b = await create("Batch B", "300");
  const date = recentDate(1);
  for (const line of [
    { flock_id: a, deaths: "10", eggs_large: "200", eggs_medium: "120", eggs_small: "60", eggs_cracked: "12" },
    { flock_id: b, eggs_large: "100", eggs_medium: "60", eggs_small: "15", eggs_cracked: "5" },
  ]) assert.equal((await api("POST", "flocks/record", { token: manager.token, json: { date, lines: [line] } })).status, 201);
  const requests = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.filter(r => r.status === "PENDING");
  assert.equal(requests.length, 2);
  for (const r of requests) assert.equal((await api("POST", `flocks/requests/${r.id}/approve`, { token: ceo.token, json: {} })).status, 200);
  const rows = (await api("GET", `flocks/daily?date=${date}`, { token: ceo.token })).body.flocks;
  const one = rows.find(r => r.id === a), two = rows.find(r => r.id === b);
  assert.equal(one.closing, 490);
  assert.equal(one.eggs, "392.00");
  assert.equal(one.eggs_cracked, "12.00");
  assert.equal(Number(one.production_rate), 80);
  assert.equal(two.closing, 300);
  assert.equal(two.eggs, "180.00");
  assert.equal(two.eggs_cracked, "5.00");
  assert.equal(Number(two.production_rate), 60);
});

test("health, weight, per-flock profit, and switching a manager up to general manager", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "House 9", birds: "400", placed_date: "2026-01-01" } })).body.id;

  // Vaccination & health: a vaccine with a cost and a next-due date.
  const h = await api("POST", `flocks/${flock}/health`, { token: manager.token, json: { kind: "vaccine", name: "Newcastle", cost: "150", record_date: recentDate(3), next_due: "2026-06-01" } });
  assert.equal(h.status, 201);
  const health = (await api("GET", `flocks/${flock}/health`, { token: ceo.token })).body;
  assert.equal(health.events.length, 1);
  assert.equal(health.events[0].name, "Newcastle");
  assert.equal(health.events[0].cost, "150.00");

  // Weight & growth: two readings give the gain.
  await api("POST", `flocks/${flock}/weight`, { token: manager.token, json: { grams: "1000", sample: "10", record_date: recentDate(10) } });
  await api("POST", `flocks/${flock}/weight`, { token: manager.token, json: { grams: "1500", sample: "10", record_date: recentDate(0) } });
  const weight = (await api("GET", `flocks/${flock}/weight`, { token: ceo.token })).body;
  assert.equal(weight.latest_kg, "1.50");
  assert.equal(weight.gain_kg, "0.50");

  // Per-flock profit: prices, eggs and birds sold (approved), and a feed cost.
  await api("POST", "settings/flock-prices", { token: ceo.token, json: { egg_crate_price: "45", bird_price: "90" } });
  await api("POST", "flocks/record", { token: manager.token, json: { date: recentDate(2), lines: [{ flock_id: flock, eggs: "300", sold: "5" }] } });
  const reqId = (await api("GET", "flocks/requests", { token: ceo.token })).body.requests.find((r) => r.status === "PENDING").id;
  await api("POST", `flocks/requests/${reqId}/approve`, { token: ceo.token, json: {} });
  await api("POST", `flocks/${flock}/feed`, { token: manager.token, json: { kg: "100", cost: "200", record_date: recentDate(2) } });
  const profit = (await api("GET", `flocks/${flock}/profit`, { token: ceo.token })).body;
  // revenue = 10 crates x 45 + 5 birds x 90 = 900; costs = feed 200 + health 150 = 350; profit = 550.
  assert.equal(profit.revenue, "900.00");
  assert.equal(profit.costs, "350.00");
  assert.equal(profit.profit, "550.00");

  // Role switch: the owner promotes the production manager to General Manager, who can then add staff.
  const sw = await api("POST", `staff/${manager.id}/role`, { token: ceo.token, json: { role: "CEO" } });
  assert.equal(sw.status, 200);
  assert.equal(sw.body.role, "CEO");
  assert.equal((await api("GET", "me", { token: manager.token })).status, 401);
  const relogin = await api("POST", "auth/login", { json: { username: manager.username, password: PASSWORD, role: "CEO" } });
  assert.equal(relogin.status, 200);
  const made = await api("POST", "staff", { token: relogin.body.token, json: { username: "gm2", password: "a-long-password-2", role: "CEO" } });
  assert.equal(made.status, 201);
  // A cashier cannot switch roles.
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  const denied = await api("POST", `staff/${cashier.id}/role`, { token: cashier.token, json: { role: "CEO" } });
  assert.equal(denied.status, 403);
});

// ---------------------------------------------------------------- credit and expenses

test("a credit sale is owed, and can be paid back part in cash", async () => {
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("50.00", "Bag of feed");
  const sale = (await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "2" }], credit: true, customer_name: "Auntie Efua", customer_phone: "0244000111" } })).body;
  assert.equal(sale.status, "CREDIT");
  assert.equal(sale.outstanding, "100.00");
  const pay = await api("POST", `credit/${sale.id}/pay/cash`, { token: cashier.token, json: { amount: "40" } });
  assert.equal(pay.body.outstanding, "60.00");
  const list = await api("GET", "credit?q=efua", { token: cashier.token });
  assert.equal(list.body.sales.length, 1);
});

test("a credit limit blocks a sale that would push a customer over it, and the owner summary totals what is owed", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("50.00", "Layer feed");
  const set = await api("POST", "settings/credit", { token: ceo.token, json: { credit_limit: "120", credit_overdue_days: "14" } });
  assert.equal(set.status, 200);
  assert.equal(set.body.credit_limit, 120);
  // First credit sale of GHS 100 is under the limit and goes through.
  const first = await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "2" }], credit: true, customer_name: "Kofi Mensah", customer_phone: "0201234567" } });
  assert.equal(first.body.status, "CREDIT");
  // A second GHS 100 for the same customer would be 200 total -> over 120 -> refused.
  const over = await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "2" }], credit: true, customer_name: "Kofi Mensah", customer_phone: "0201234567" } });
  assert.equal(over.status, 409);
  assert.match(over.body.error, /credit limit/i);
  // The owner's "who still owes" summary shows Kofi owing exactly 100.
  const summary = await api("GET", "credit/summary", { token: ceo.token });
  assert.equal(summary.body.total_outstanding, "100.00");
  const kofi = summary.body.customers.find((c) => c.phone === "0201234567");
  assert.equal(kofi.outstanding, "100.00");
});

test("expenses: a manager records, a salary needs a payee, and the CEO voids with a reason", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const noPayee = await api("POST", "expenses", { token: manager.token, json: { date: recentDate(2), category: "Salary", amount: "1200" } });
  assert.equal(noPayee.status, 400);
  const exp = await api("POST", "expenses", { token: manager.token, json: { date: recentDate(2), category: "Salary", amount: "1200", payee: "Yaw" } });
  assert.equal(exp.status, 201);
  const cannotVoid = await api("POST", `expenses/${exp.body.id}/void`, { token: manager.token, json: { reason: "x" } });
  assert.equal(cannotVoid.status, 403);
  const voided = await api("POST", `expenses/${exp.body.id}/void`, { token: ceo.token, json: { reason: "entered twice" } });
  assert.equal(voided.status, 200);
});

// ---------------------------------------------------------------- reports

test("the summary report balances money received against money spent", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("30.00", "Report item");
  const sale = (await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "1" }] } })).body;
  await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "30" } });
  await api("POST", "expenses", { token: ceo.token, json: { date: new Date().toISOString().slice(0, 10), category: "Fuel", amount: "10" } });
  const today = new Date().toISOString().slice(0, 10);
  const r = await api("GET", `reports/summary?from=${today}&to=${today}`, { token: ceo.token });
  assert.equal(r.status, 200);
  assert.match(r.text, /Eastward Farms summary/);
  assert.match(r.text, /BALANCE \(received minus spent\),20\.00/);
});

test("CEO multi-flock save rolls back completely when any flock is invalid", async () => {
  const ceo = await makePerson("CEO");
  const product = (await api("POST", "products", { token: ceo.token, json: { name: "Eggs large", unit: "crate", price: "50" } })).body.id;
  const create = async name => (await api("POST", "flocks", { token: ceo.token, json: { name, birds: "100", placed_date: recentDate(5) } })).body.id;
  const a = await create("First house"), b = await create("Second house");
  const date = recentDate(1);
  const lines = [{ flock_id: a, eggs_large: "30", deaths: "1" }, { flock_id: b, deaths: "101" }];
  const record = () => api("POST", "flocks/record", { token: ceo.token, json: { date, lines } });
  assert.equal((await record()).status, 409);
  assert.equal((await api("GET", "flocks/requests", { token: ceo.token })).body.requests.length, 0);
  const available = async () => (await api("GET", "products", { token: ceo.token })).body.products.find(p => p.id === product).available;
  assert.equal(await available(), "0.00");
  lines[1].deaths = "1";
  assert.equal((await record()).status, 201);
  assert.equal(await available(), "1.00");
});

test("cashier receipts are reported on payment date; unpaid sales are not marked paid; long daily sheets are refused", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("30", "Report balance item");
  const make = () => api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "1" }] } });
  const prior = (await make()).body;
  await api("POST", `sales/${prior.id}/pay/cash`, { token: cashier.token, json: { tendered: "30" } });
  await db()`update farm.sales set created_at = ${new Date(Date.now() - 86400000)} where id = ${prior.id}`;
  await make(); // open, unpaid sale today
  const today = recentDate(0);
  const cashiers = await api("GET", `reports/cashiers?from=${today}&to=${today}`, { token: ceo.token });
  assert.equal(cashiers.status, 200);
  assert.match(cashiers.text, /,0,0,1,30\.00,0\.00,30\.00/);
  const summary = await api("GET", `reports/summary?from=${today}&to=${today}`, { token: ceo.token });
  assert.match(summary.text, /Paid-at-till sales value,0\.00/);
  assert.match(summary.text, /Unpaid till sales value,30\.00/);
  assert.match(summary.text, /BALANCE \(received minus spent\),30\.00/);
  for (const report of ["daily", "flocks"]) assert.equal((await api("GET", `reports/${report}?from=${recentDate(62)}&to=${today}`, { token: ceo.token })).status, 400);
});

// ---------------------------------------------------------------- password resets

test("reset: a cashier asks, the CEO approves, a code is emailed to the CEO, and the cashier sets a new password", async () => {
  const ceo = await makePerson("CEO", { username: "boss" });
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { username: "ama", reportsTo: manager.id });
  await api("POST", "settings/email", { token: ceo.token, json: { ceo_email: "boss@example.com", api_key: "xkeysib-test-key-123456", sender: "farm@example.com" } });
  await api("POST", "auth/forgot", { json: { username: "ama", role: "CASHIER" } });
  const reqId = (await api("GET", "resets", { token: ceo.token })).body.requests[0].id;
  const approve = await api("POST", `resets/${reqId}/approve`, { token: ceo.token });
  assert.equal(approve.status, 200);
  const mail = emails.at(-1);
  assert.equal(mail.to, "boss@example.com");
  const code = mail.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)[0];
  const done = await api("POST", "auth/reset", { json: { username: "ama", code, password: "brand-new-pass-1" } });
  assert.equal(done.status, 200);
  const login = await api("POST", "auth/login", { json: { username: "ama", password: "brand-new-pass-1", role: "CASHIER" } });
  assert.equal(login.status, 200);
});

test("wrong reset codes are counted and lock the request after five tries", async () => {
  const ceo = await makePerson("CEO", { username: "boss" });
  const manager = await makePerson("MANAGER");
  await makePerson("CASHIER", { username: "ama", reportsTo: manager.id });
  await api("POST", "settings/email", { token: ceo.token, json: { ceo_email: "boss@example.com", api_key: "xkeysib-test-key-123456", sender: "farm@example.com" } });
  await api("POST", "auth/forgot", { json: { username: "ama", role: "CASHIER" } });
  const reqId = (await api("GET", "resets", { token: ceo.token })).body.requests[0].id;
  await api("POST", `resets/${reqId}/approve`, { token: ceo.token });
  for (let i = 0; i < 5; i++) {
    const r = await api("POST", "auth/reset", { json: { username: "ama", code: "AAAA-AAAA", password: "whatever-123" } });
    assert.equal(r.status, 400);
  }
  const [row] = await db()`select status from farm.password_resets where id = ${reqId}`;
  assert.equal(row.status, "EXPIRED");
});

test("the CEO can set a password directly for a request, which signs the person out", async () => {
  const ceo = await makePerson("CEO", { username: "boss" });
  const manager = await makePerson("MANAGER");
  const ama = await makePerson("CASHIER", { username: "ama", reportsTo: manager.id });
  await api("POST", "settings/email", { token: ceo.token, json: { ceo_email: "boss@example.com", api_key: "xkeysib-test-key-123456", sender: "farm@example.com" } });
  await api("POST", "auth/forgot", { json: { username: "ama", role: "CASHIER" } });
  const reqId = (await api("GET", "resets", { token: ceo.token })).body.requests[0].id;
  const set = await api("POST", `resets/${reqId}/set-password`, { token: ceo.token, json: { password: "set-by-ceo-123" } });
  assert.equal(set.status, 200);
  // Their old token no longer works.
  assert.equal((await api("GET", "me", { token: ama.token })).status, 401);
  assert.equal((await api("POST", "auth/login", { json: { username: "ama", password: "set-by-ceo-123", role: "CASHIER" } })).status, 200);
});

// ---------------------------------------------------------------- settings

test("only the CEO can read or change Pay and Claim settings, and saved secrets are never returned", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  assert.equal((await api("GET", "settings/payclaim", { token: manager.token })).status, 403);
  const save = await api("POST", "settings/payclaim", { token: ceo.token, json: { api_key: "pck_live_SavedKey12345", webhook_secret: "whsec_SavedSecret12345", receiving_number: "0551234567" } });
  assert.equal(save.body.api_key.set, true);
  assert.match(save.text, /ends in 2345/);
  assert.ok(!save.text.includes("SavedKey12345"));
  // The cashier sees the receiving number the CEO saved, but never the keys.
  const { cashier } = await readyCashier();
  const me = await api("GET", "me", { token: cashier.token });
  assert.equal(me.body.policy.receiving_number, "0551234567");
});

test("a key saved in the app is used for provider calls and is stored encrypted at rest", async () => {
  const ceo = await makePerson("CEO");
  await api("POST", "settings/payclaim", { token: ceo.token, json: { api_key: "pck_live_AppSavedKey12345" } });
  const [row] = await db()`select value, is_secret from farm.app_settings where \`key\` = 'payclaim_api_key'`;
  assert.equal(row.is_secret, true);
  assert.ok(row.value.startsWith("v1."));
  assert.ok(!row.value.includes("AppSavedKey"));
});

// ---------------------------------------------------------------- database lockdown

test("audit events cannot be modified or deleted", async () => {
  const ceo = await makePerson("CEO");
  await api("GET", "me", { token: ceo.token }); // produces no audit, but login did at makePerson? ensure at least one row
  await db()`insert into farm.audit_events (actor_id, action, detail) values (${ceo.id}, 'test.event', '{}')`;
  await assert.rejects(db()`update farm.audit_events set action = 'x' where action = 'test.event'`, /Audit/i);
  await assert.rejects(db()`delete from farm.audit_events where action = 'test.event'`, /Audit/i);
});

test("the developer sees and resolves unmatched payments; a cashier cannot", async () => {
  const dev = await makePerson("DEVELOPER");
  const e = credited("");
  await signedWebhook({ ...e, event: "payment.received", data: { ...e.data, reference: null } });
  const list = await api("GET", "payments/unmatched", { token: dev.token });
  assert.equal(list.body.payments.length, 1);
  const id = list.body.payments[0].id;
  const resolve = await api("POST", `payments/unmatched/${id}/resolve`, { token: dev.token, json: { note: "refunded" } });
  assert.equal(resolve.status, 200);
  const { cashier } = await readyCashier();
  assert.equal((await api("GET", "payments/unmatched", { token: cashier.token })).status, 403);
});

test("daily water: access, input validation, duplicate prevention and per-bird history", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER");
  const created = await api("POST", "flocks", { token: ceo.token, json: { name: "Water house", birds: 100, placed_date: recentDate(3) } });
  assert.equal(created.status, 201);
  const route = `flocks/${created.body.id}/environment`;
  const payload = {record_date: recentDate(1), water_l: "25.5", temperature_c: "31.2", humidity_pct: "75"};
  assert.equal((await api("GET", route, { token: cashier.token })).status, 403);
  assert.equal((await api("POST", route, { token: cashier.token, json: payload })).status, 403);
  assert.equal((await api("POST", route, { token: manager.token, json: {...payload, humidity_pct: 101} })).status, 400);
  assert.equal((await api("POST", route, { token: manager.token, json: {...payload, record_date: recentDate(4)} })).status, 400);
  assert.equal((await api("POST", route, { token: manager.token, json: payload })).status, 201);
  assert.equal((await api("POST", route, { token: manager.token, json: payload })).status, 409);
  assert.equal((await api("POST", route, { token: manager.token, json: {record_date: recentDate(0), water_l: 0} })).status, 201);
  const result = await api("GET", route, { token: ceo.token });
  assert.equal(result.body.entries.length, 2);
  assert.equal(result.body.entries[0].water_l, "0.00");
  assert.equal(result.body.entries[0].temperature_c, "");
  assert.equal(result.body.entries[1].ml_per_bird, "255");
  assert.equal(result.body.entries[1].humidity_pct, "75.00");
});

test("30-egg crates: whole eggs, zero production, grade correction, exact estimated value", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const flock = (await api("POST", "flocks", { token: ceo.token, json: { name: "Crate house", birds: 120, placed_date: recentDate(4) } })).body.id;
  const post = (line, date = recentDate(1)) => api("POST", "flocks/record", { token: manager.token, json: { date, lines: [{ flock_id: flock, ...line }] } });
  assert.equal((await post({eggs_large: "1.5"})).status, 400);
  assert.equal((await post({eggs_large: "90", eggs: "2"})).status, 400);
  assert.equal((await post({eggs_large: "80", eggs_medium: "11", eggs_cracked: "10"})).status, 201);
  const id = (await api("GET", "flocks/requests", {token: ceo.token})).body.requests[0].id;
  assert.equal((await api("POST", `flocks/requests/${id}/approve`, {token: ceo.token, json: {eggs: "90"}})).status, 400);
  assert.equal((await api("POST", `flocks/requests/${id}/approve`, {token: ceo.token, json: {eggs_large: "81"}})).status, 200);
  await api("POST", "settings/flock-prices", {token: ceo.token, json: {egg_crate_price: "45.50"}});
  await api("POST", `flocks/${flock}/feed`, {token: manager.token, json: {kg: "30", cost: "10", record_date: recentDate(1)}});
  const feed = (await api("GET", `flocks/${flock}/feed`, {token: ceo.token})).body;
  assert.equal(feed.eggs_count, "102.00");
  assert.equal(feed.eggs_crates, "3.40");
  assert.equal(feed.kg_per_crate, "8.82");
  const profit = (await api("GET", `flocks/${flock}/profit`, {token: ceo.token})).body;
  assert.equal(profit.cracked_eggs, "10.00");
  assert.equal(profit.sellable_eggs, "92.00");
  assert.equal(profit.eggs_crates, "3.07");
  assert.equal(profit.egg_revenue, "139.53"); // 92 x 45.50 / 30, round only once.
  assert.equal(profit.profit, "129.53");
  assert.equal((await post({eggs_large:"0"}, recentDate(0))).status, 201);
  const zero = (await api("GET", "flocks/requests", {token:ceo.token})).body.requests.find(r => r.status === "PENDING");
  assert.equal((await api("POST", `flocks/requests/${zero.id}/approve`, {token:ceo.token, json:{}})).status, 200);
  const daily = (await api("GET", `flocks/daily?date=${recentDate(0)}`, {token:ceo.token})).body.flocks[0];
  assert.equal(daily.production_rate,"0");
});

test("flock insights: permissions, weekly metrics, traceability resolution and vaccine supersession", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER");
  const flock = (await api("POST","flocks",{token:ceo.token,json:{name:"Insight house",birds:100,placed_date:recentDate(14)}})).body.id;
  const other = (await api("POST","flocks",{token:ceo.token,json:{name:"Other house",birds:10,placed_date:recentDate(14)}})).body.id;
  const route = "flocks/"+flock;
  const operation = {record_date:recentDate(1),kind:"CLEANING",reference:"House 1",note:"Cleaned; follow-up required",needs_action:true};
  assert.equal((await api("GET",route+"/insights",{token:cashier.token})).status,403);
  assert.equal((await api("GET","flocks/alerts",{token:cashier.token})).status,403);
  assert.equal((await api("POST",route+"/operations",{token:cashier.token,json:operation})).status,403);
  assert.equal((await api("POST",route+"/operations",{token:manager.token,json:{...operation,record_date:"2026-02-30"}})).status,400);
  assert.equal((await api("POST",route+"/operations",{token:manager.token,json:{...operation,needs_action:"false"}})).status,400);
  const recorded=await api("POST",route+"/operations",{token:manager.token,json:operation});
  assert.equal(recorded.status,201,JSON.stringify(recorded.body));
  const entry=recorded.body.id;
  assert.equal((await api("POST","flocks/"+other+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Checked"}})).status,404);
  assert.equal((await api("POST",route+"/targets",{token:manager.token,json:{laying_rate:90}})).status,403);
  assert.equal((await api("POST",route+"/targets",{token:ceo.token,json:{laying_rate:101}})).status,400);
  assert.equal((await api("POST",route+"/targets",{token:ceo.token,json:{laying_rate:85,feed_kg_per_crate:4}})).status,200);
  for(let i=1;i<=7;i++){
    assert.equal((await api("POST","flocks/record",{token:ceo.token,json:{date:recentDate(i),lines:[{flock_id:flock,eggs_large:90}]}})).status,201);
    assert.equal((await api("POST",route+"/feed",{token:manager.token,json:{record_date:recentDate(i),kg:12,cost:10}})).status,201);
  }
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"Newcastle",record_date:recentDate(5),next_due:"2026-02-30"}})).status,400);
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"Newcastle",record_date:recentDate(5),next_due:recentDate(0)}})).status,201);
  let r=await api("GET",route+"/insights",{token:manager.token});
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.current.eggs,630);
  assert.equal(r.body.current.crates,21);
  assert.equal(r.body.current.forecast_eggs,630);
  assert.equal(r.body.current.laying_rate,90);
  assert.equal(r.body.current.feed_kg_per_crate,4);
  assert.equal(r.body.previous.eggs,null);
  assert.equal(r.body.targets.laying_rate,85);
  assert.equal(r.body.health_alerts[0].status,"DUE_TODAY");
  assert.equal(r.body.operations[0].open,true);
  let alerts=(await api("GET","flocks/alerts",{token:manager.token})).body;
  assert.equal(alerts.operations[0].open_count,1);
  assert.equal(alerts.vaccines.length,1);
  assert.equal((await api("POST",route+"/health",{token:manager.token,json:{kind:"VACCINE",name:"newcastle",record_date:recentDate(0),next_due:recentDate(-10)}})).status,201);
  assert.equal((await api("POST",route+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Checked and completed"}})).status,200);
  assert.equal((await api("POST",route+"/operations/"+entry+"/resolve",{token:manager.token,json:{resolution:"Repeat"}})).status,409);
  alerts=(await api("GET","flocks/alerts",{token:ceo.token})).body;
  assert.equal(alerts.operations.length,0);
  assert.equal(alerts.vaccines.length,0);
  r=await api("GET",route+"/insights",{token:ceo.token});
  assert.equal(r.body.operations[0].resolution,"Checked and completed");
  assert.equal(r.body.operations[0].open,false);
  assert.equal((await api("POST","flocks/record",{token:ceo.token,json:{date:recentDate(0),lines:[{flock_id:flock,sold:1}]}})).status,201);
  r=await api("GET",route+"/insights",{token:ceo.token});
  assert.equal(r.body.current.forecast_eggs,null);
});

test("a manager can withdraw only their own pending flock record, then resubmit", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const other = await makePerson("MANAGER");
  const date = recentDate(1);
  const flock = (await api("POST","flocks",{token:ceo.token,json:{name:"Training flock",birds:100,placed_date:date}})).body.id;
  const payload = {date,lines:[{flock_id:flock,eggs_large:70}]};
  assert.equal((await api("POST","flocks/record",{token:manager.token,json:payload})).status,201);
  const id = (await api("GET","flocks/requests",{token:ceo.token})).body.requests[0].id;
  const path = "flocks/requests/"+id+"/withdraw";
  assert.equal((await api("POST",path,{token:other.token,json:{note:"not mine"}})).status,409);
  assert.equal((await api("POST",path,{token:manager.token,json:{note:"wrong count"}})).status,200);
  assert.equal((await api("POST","flocks/record",{token:manager.token,json:payload})).status,201);
});

test("poor GPS never blocks attendance or saves coordinates", async () => {
  const manager = await makePerson("MANAGER");
  const r = await api("POST", "shift/clock-in", { token: manager.token, json: { latitude: 5.8, longitude: -0.3, accuracy: 100, mock: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.policy.workplace_configured, false);
  const [row] = await db()`select clock_in_latitude, clock_in_longitude from farm.work_sessions where employee_id = ${manager.id}`;
  assert.equal(row.clock_in_latitude, null);
  assert.equal(row.clock_in_longitude, null);
  const points = await api("POST", "location/points", { token: manager.token, json: { points: [{ latitude: 5.8, longitude: -0.3 }] } });
  assert.deepEqual(points.body, { accepted: 0, rejected: 1 });
  assert.equal((await api("POST", "shift/clock-out", { token: manager.token, json: {} })).status, 200);
});

test("approved mortality-only record can be corrected on the original date without duplicating stock", async () => {
  const ceo = await makePerson("CEO"), manager = await makePerson("MANAGER");
  const date = recentDate(1);
  const flock = (await api("POST","flocks",{token:ceo.token,json:{name:"Correction house",birds:100,placed_date:recentDate(5)}})).body.id;
  const product = (await api("POST","products",{token:ceo.token,json:{name:"Large eggs",unit:"crate",price:"45"}})).body.id;
  assert.ok(product);
  assert.equal((await api("POST","flocks/record",{token:manager.token,json:{date,lines:[{flock_id:flock,deaths:"10"}]}})).status,201);
  const list = async () => (await api("GET","flocks/requests",{token:ceo.token})).body.requests;
  const id = (await list())[0].id;
  const path = "flocks/requests/"+id+"/approve";
  assert.equal((await api("POST",path,{token:ceo.token,json:{}})).status,200);
  const revision = (await list())[0].decided_at;
  const body = {correction_reason:"Eggs omitted",expected_decided_at:revision,eggs_large:"75",eggs_cracked:"5",deaths:"8"};
  assert.equal((await api("POST",path,{token:manager.token,json:body})).status,403);
  assert.equal((await api("POST",path,{token:ceo.token,json:{...body,record_date:recentDate(2)}})).status,400);
  const corrected = await api("POST",path,{token:ceo.token,json:body});
  assert.equal(corrected.status,200,corrected.text);
  let row = (await list())[0];
  assert.equal(row.record_date,date);
  assert.equal(row.eggs,"80.00");
  assert.equal(row.deaths,8);
  assert.equal(row.closing_birds,92);
  assert.equal((await list()).length,1);
  const [stock] = await db()`select sum(delta) as n from farm.stock_movements where product_id=${product}`;
  assert.equal(stock.n,"2.50");
  assert.equal((await api("POST",path,{token:ceo.token,json:body})).status,409);
  const second = await api("POST",path,{token:ceo.token,json:{correction_reason:"Recount",expected_decided_at:row.decided_at,eggs_large:"45"}});
  assert.equal(second.status,200,second.text);
  row=(await list())[0];
  assert.equal(row.eggs,"50.00");
  const [balance] = await db()`select sum(delta) as n from farm.stock_movements where product_id=${product}`;
  assert.equal(balance.n,"1.50");
  const [audit] = await db()`select count(*) as n from farm.audit_events where action='flock.corrected'`;
  assert.equal(Number(audit.n),2);
  const daily=(await api("GET","flocks/daily?date="+date,{token:ceo.token})).body.flocks[0];
  assert.equal(daily.closing,92);
  assert.equal(daily.eggs,"50.00");
  const impossible = await api("POST",path,{token:ceo.token,json:{correction_reason:"Invalid population",expected_decided_at:row.decided_at,deaths:"101"}});
  assert.equal(impossible.status,409);
  assert.equal((await list())[0].deaths,8);
  // A later write-off has consumed the eggs, so a backdated reduction cannot
  // silently create a negative balance or partially alter the bird counts.
  const used = await api("POST","stock/requests",{token:ceo.token,json:{product_id:product,kind:"WRITE_OFF",quantity:"1.50",note:"Used stock",date:recentDate(0)}});
  assert.equal(used.status,201,used.text);
  const blocked = await api("POST",path,{token:ceo.token,json:{correction_reason:"Would remove used eggs",expected_decided_at:row.decided_at,eggs_large:"0",deaths:"9"}});
  assert.equal(blocked.status,409,blocked.text);
  assert.equal((await list())[0].deaths,8);
  assert.equal((await list())[0].eggs,"50.00");
});

// ---------------------------------------------------------------- daily sales history
test("General Manager daily sales combines normalized egg quantities and confirmed payments, excluding open and cancelled sales", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const { cashier } = await readyCashier(manager);
  const product_id = await stockedProduct("10.00", "Large eggs");
  const day = recentDate();
  const create = async (quantity, extra = {}) => (await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity }], ...extra } })).body;
  const paid = await create("17.93");
  assert.equal((await api("POST", `sales/${paid.id}/pay/cash`, { token: cashier.token, json: { tendered: "180.00" } })).body.status, "PAID");
  const credit = await create("2.87", { credit: true, customer_name: "Test Buyer", customer_phone: "0244000111" });
  assert.equal(credit.status, "CREDIT");
  await create("1");
  const cancelled = await create("1");
  await api("POST", `sales/${cancelled.id}/cancel`, { token: cashier.token });
  const path = "daily-sales?date=" + day;
  const r = await api("GET", path, { token: ceo.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.sales_total, "208.00");
  assert.equal(r.body.cash_received, "179.30");
  assert.equal(r.body.total_received, "179.30");
  assert.equal(r.body.credit_sales, "28.70");
  assert.equal(r.body.sale_count, 2);
  assert.equal(r.body.total_eggs, 624);
  assert.deepEqual(r.body.grades, { large: 624, medium: 0, small: 0 });
  assert.equal(r.body.products.length, 1);
  assert.equal(r.body.products[0].eggs, 624);
  assert.equal((await api("GET", path, { token: manager.token })).status, 403);
  assert.equal((await api("GET", path, { token: cashier.token })).status, 403);
  const prior = await api("GET", "daily-sales?date=" + recentDate(1), { token: ceo.token });
  assert.equal(prior.body.sales_total, "0.00");
  assert.equal(prior.body.total_eggs, 0);
  assert.equal((await api("GET", "daily-sales?date=2026-02-30", { token: ceo.token })).status, 400);
});
