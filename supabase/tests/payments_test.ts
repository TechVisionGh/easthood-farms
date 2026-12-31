import assert from "node:assert/strict";
import { api, credited, fakeProvider, newSale, readyCashier, resetDatabase, signedWebhook, stockedProduct, sql, WEBHOOK_SECRET } from "./helpers.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

const sums = async (saleId: number) => {
  const [r] = await sql`select coalesce(sum(amount) filter (where status = 'SUCCESSFUL'), 0)::text as paid,
                               count(*) filter (where status = 'SUCCESSFUL')::int as n
                        from farm.payments where sale_id = ${saleId}`;
  return r as { paid: string; n: number };
};

// ---------------------------------------------------------------- gates

t("a cashier who is not ready cannot sell", async () => {
  const { cashier } = await readyCashier();
  const body = { items: [{ product_id: await stockedProduct("10"), quantity: "1" }] };

  await sql`update farm.work_sessions set clock_out_at = now() where employee_id = ${cashier.id}`;
  assert.match((await api("POST", "sales", { token: cashier.token, json: body })).body.error, /Clock in/);
  await sql`insert into farm.work_sessions (employee_id) values (${cashier.id})`;

  await sql`update farm.kyc_profiles set status = 'PENDING' where employee_id = ${cashier.id}`;
  assert.match((await api("POST", "sales", { token: cashier.token, json: body })).body.error, /KYC/);
  await sql`update farm.kyc_profiles set status = 'APPROVED' where employee_id = ${cashier.id}`;

  await sql`update farm.location_consents set granted = false where employee_id = ${cashier.id}`;
  assert.equal((await api("POST", "sales", { token: cashier.token, json: body })).status, 201, "GPS consent is no longer required for sales");
});

t("sale totals are exact, prices come from the CEO list, bad items are refused", async () => {
  const { cashier } = await readyCashier();
  const chicken = await stockedProduct("33.33", "Chicken");
  const eggs = await stockedProduct("0.10", "Cheap eggs");
  const r = await api("POST", "sales", {
    token: cashier.token,
    // A price typed by the cashier is ignored.
    json: { items: [{ product_id: chicken, quantity: "2.5", unit_price: "1" }, { product_id: eggs, quantity: "3" }] },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.total, "83.63"); // 83.325 rounds half up to 83.33, plus 0.30
  assert.equal(r.body.items[0].unit_price, "33.33");
  assert.equal(r.body.items[0].line_total, "83.33");
  for (const item of [
    { product_id: chicken, quantity: "0" },
    { product_id: chicken, quantity: "-1" },
    { product_id: chicken, quantity: "abc" },
    { product_id: 999999, quantity: "1" },
    { description: "Free text", quantity: "1", unit_price: "5" },
  ]) {
    const res = await api("POST", "sales", { token: cashier.token, json: { items: [item] } });
    assert.ok(res.status === 409 || res.status === 400, JSON.stringify(item));
  }
  assert.equal((await api("POST", "sales", { token: cashier.token, json: { items: [] } })).status, 409);
});

t("a cashier cannot see or pay another cashier's sale", async () => {
  const { cashier: a, manager } = await readyCashier();
  const { cashier: b } = await readyCashier(manager);
  const sale = await newSale(a.token);
  assert.equal((await api("GET", `sales/${sale.id}`, { token: b.token })).status, 404);
  assert.equal((await api("POST", `sales/${sale.id}/pay/cash`, { token: b.token, json: { tendered: "10" } })).status, 404);
});

// ---------------------------------------------------------------- cash

t("cash with change counts only the amount due, and is audited", async () => {
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "37.50");
  const r = await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "50" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "PAID");
  assert.equal(r.body.paid, "37.50");
  const p = r.body.payments[0];
  assert.deepEqual([p.method, p.amount, p.amount_tendered, p.change_given], ["CASH", "37.50", "50.00", "12.50"]);
  const logged = await sql`select detail from farm.audit_events where action = 'payment.cash_recorded'`;
  assert.equal(logged[0].detail.change, "12.50");
});

t("short cash is refused, and a paid sale cannot be paid twice", async () => {
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "20");
  const short = await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "19.99" } });
  assert.equal(short.status, 409);
  assert.equal((await sums(sale.id)).n, 0);
  assert.equal((await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "20" } })).status, 200);
  assert.equal((await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "20" } })).status, 409);
  assert.equal((await sums(sale.id)).n, 1);
});

t("double-tapped cash records exactly one payment", async () => {
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token, "10");
  const results = await Promise.all(
    Array.from({ length: 5 }, () => api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "10" } })),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal((await sums(sale.id)).n, 1);
});

// ---------------------------------------------------------------- MoMo code and webhook

t("a code is pending and not revenue; a second tap returns the same code", async () => {
  const { cashier } = await readyCashier();
  const calls = fakeProvider({ code: "PCAAAAAAA" });
  const sale = await newSale(cashier.token);
  const first = await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal(first.status, 200);
  assert.equal(first.body.payments[0].code, "PCAAAAAAA");
  assert.equal(first.body.paid, "0.00");
  assert.equal(first.body.status, "OPEN");
  const second = await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal(second.body.payments.length, 1);
  assert.equal(calls.paths.filter((p) => p === "POST /references").length, 1);
});

t("provider failure creates nothing", async () => {
  const { cashier } = await readyCashier();
  Deno.env.set("PAYCLAIM_API_KEY", "");
  const sale = await newSale(cashier.token);
  const r = await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal(r.status, 502);
  assert.equal((await api("GET", `sales/${sale.id}`, { token: cashier.token })).body.payments.length, 0);
});

t("webhook: bad signature, tampered body, stale timestamp and missing secret are all refused", async () => {
  fakeProvider({ code: "PCBBBBBBB" });
  const evt = credited("PCBBBBBBB");
  assert.equal((await signedWebhook(evt, { secret: "whsec_wrong" })).status, 401);
  assert.equal((await signedWebhook(evt, { tamper: true })).status, 401);
  assert.equal((await signedWebhook(evt, { omitSignature: true })).status, 401);
  assert.equal((await signedWebhook(evt, { timestamp: Math.floor(Date.now() / 1000) - 400 })).status, 401);
  Deno.env.set("PAYCLAIM_WEBHOOK_SECRET", "");
  assert.equal((await signedWebhook(evt)).status, 503);
  Deno.env.set("PAYCLAIM_WEBHOOK_SECRET", WEBHOOK_SECRET);
  const [{ n }] = await sql`select count(*)::int as n from farm.webhook_deliveries`;
  assert.equal(n, 0);
});

t("payment.credited for the right code marks the sale paid, using the provider's amount", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCCCCCCCC" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal((await signedWebhook(credited("PCCCCCCCC", { amount: 10 }))).status, 200);
  const after = await api("GET", `sales/${sale.id}`, { token: cashier.token });
  assert.equal(after.body.status, "PAID");
  assert.equal(after.body.payments[0].status, "SUCCESSFUL");
  const [p] = await sql`select network, payer_name, balance_verified from farm.payments where sale_id = ${sale.id}`;
  assert.deepEqual([p.network, p.payer_name, p.balance_verified], ["MTN", "Kofi Payer", true]);
});

t("a retried delivery, or the same payment under a new delivery id, credits once", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCDDDDDDD" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  const evt = credited("PCDDDDDDD", { id: "prov-1", delivery: "evt-1" });
  assert.equal((await signedWebhook(evt)).status, 200);
  assert.equal((await signedWebhook(evt)).status, 200);
  assert.equal((await signedWebhook({ ...evt, id: "evt-2" })).status, 200);
  assert.equal((await sums(sale.id)).n, 1);
  const [{ n }] = await sql`select count(*)::int as n from farm.webhook_deliveries`;
  assert.equal(n, 2);
});

t("simultaneous copies of one delivery credit exactly once", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCEEEEEEE" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  const evt = credited("PCEEEEEEE", { id: "prov-race", delivery: "evt-race" });
  const results = await Promise.all(Array.from({ length: 6 }, () => signedWebhook(evt)));
  assert.ok(results.every((r) => r.status === 200 || r.status === 500));
  assert.ok(results.some((r) => r.status === 200));
  assert.equal((await sums(sale.id)).n, 1);
  assert.equal((await sums(sale.id)).paid, "10.00");
});

t("two different deliveries for the same provider payment at once still credit once", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCFFFFFFF" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  const a = credited("PCFFFFFFF", { id: "prov-same", delivery: "evt-a" });
  const b = credited("PCFFFFFFF", { id: "prov-same", delivery: "evt-b" });
  await Promise.all([signedWebhook(a), signedWebhook(b), signedWebhook(a), signedWebhook(b)]);
  assert.equal((await sums(sale.id)).n, 1);
});

t("a wrong amount is not credited and is kept for review", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCGGGGGGG" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal((await signedWebhook(credited("PCGGGGGGG", { amount: 7 }))).status, 200);
  assert.equal((await sums(sale.id)).n, 0);
  const [u] = await sql`select reason from farm.unmatched_provider_payments`;
  assert.equal(u.reason, "AMOUNT_MISMATCH");
});

t("unknown code, paid-without-code and held payments are recorded and never credited", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCHHHHHHH" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });

  await signedWebhook(credited("PCZZZZZZZ"));
  await signedWebhook({ id: "e2", event: "payment.received", data: { id: "p2", amount: 10, currency: "GHS", transaction_id: "111111" } });
  await signedWebhook({ id: "e3", event: "payment.held", data: { id: "p3", amount: 10, currency: "GHS", reference: { code: "PCHHHHHHH" } } });
  await signedWebhook({ id: "e4", event: "payment.reference_mismatch", data: { id: "p4", amount: 3, reference: { code: "PCHHHHHHH" } } });
  assert.equal((await signedWebhook({ id: "e5", event: "something.new", data: {} })).status, 200);

  assert.equal((await sums(sale.id)).n, 0);
  const reasons = (await sql`select reason from farm.unmatched_provider_payments order by id`).map((r) => r.reason);
  assert.deepEqual(reasons, ["REFERENCE_MISMATCH", "RECEIVED_NO_CODE", "HELD", "REFERENCE_MISMATCH"]);
});

t("a ping from the provider is acknowledged", async () => {
  assert.equal((await signedWebhook({ id: "ping-1", event: "ping", data: {} })).status, 200);
  const [d] = await sql`select outcome from farm.webhook_deliveries`;
  assert.equal(d.outcome, "ping");
});

t("a processing failure returns 500 and leaves nothing behind, so the retry works", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCIIIIIII" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  // Make the credit blow up inside the transaction.
  await sql`alter table farm.payments add constraint boom check (status <> 'SUCCESSFUL') not valid`;
  const evt = credited("PCIIIIIII", { delivery: "evt-boom" });
  assert.equal((await signedWebhook(evt)).status, 500);
  const [{ n }] = await sql`select count(*)::int as n from farm.webhook_deliveries`;
  assert.equal(n, 0, "delivery row rolled back");
  await sql`alter table farm.payments drop constraint boom`;
  assert.equal((await signedWebhook(evt)).status, 200);
  assert.equal((await sums(sale.id)).n, 1);
});

t("cash is blocked while a code is pending; cancelling a code makes a late credit unmatched, not revenue", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCJJJJJJJ" });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal((await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "10" } })).status, 409);
  const cancelled = await api("POST", `sales/${sale.id}/momo/cancel`, { token: cashier.token });
  assert.equal(cancelled.body.payments[0].status, "CANCELLED");
  await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "10" } });
  await signedWebhook(credited("PCJJJJJJJ"));
  assert.equal((await sums(sale.id)).n, 1, "only the cash payment counts");
  const [u] = await sql`select reason from farm.unmatched_provider_payments`;
  assert.equal(u.reason, "LATE_CREDIT");
});

t("recheck credits a paid code when the webhook was missed", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCKKKKKKK", reference: { status: "paid", payment: { id: "prov-k", amount: 10, currency: "GHS", transaction_id: "5550001", network: "MTN" } } });
  const sale = await newSale(cashier.token, "10");
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  const r = await api("POST", `sales/${sale.id}/momo/recheck`, { token: cashier.token });
  assert.equal(r.body.status, "PAID");
});

// ---------------------------------------------------------------- manual claim by transaction ID

const claimOk = (amount = 10, id = "prov-claim") => ({
  status: 200, body: { claimed: true, payment: { id, amount, currency: "GHS", transaction_id: "91680001", network: "MTN", payer_name: "Kofi" } },
});

t("a successful claim records the provider's amount and marks the sale paid", async () => {
  const { cashier } = await readyCashier();
  const calls = fakeProvider({ claim: () => claimOk() });
  const sale = await newSale(cashier.token, "10");
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: " 9168 0001 " } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "PAID");
  assert.equal(r.body.payments[0].method, "MOMO_CLAIM");
  assert.equal(calls.claims[0].transaction_id, "91680001");
  assert.equal(calls.claims[0].amount, 10);
});

t("a non-numeric transaction ID is refused before the provider is called", async () => {
  const { cashier } = await readyCashier();
  const calls = fakeProvider();
  const sale = await newSale(cashier.token);
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "ABC-123" } });
  assert.equal(r.status, 409);
  assert.equal(calls.paths.length, 0);
});

t("not found credits nothing and frees the ID; already claimed is refused", async () => {
  const { cashier } = await readyCashier();
  const reasons: Record<string, string> = {};
  fakeProvider({ claim: (b) => ({ status: 200, body: { claimed: false, reason: reasons[b.transaction_id] ?? "not_found" } }) });
  const sale = await newSale(cashier.token);
  const first = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "7770001" } });
  assert.equal(first.status, 409);
  assert.match(first.body.error, /No payment found/);
  assert.equal((await sums(sale.id)).n, 0);
  reasons["7770001"] = "already_claimed";
  const again = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "7770001" } });
  assert.match(again.body.error, /already been credited/);
});

t("the same transaction ID cannot pay two sales", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ claim: () => claimOk(10, "prov-once") });
  const one = await newSale(cashier.token, "10");
  const two = await newSale(cashier.token, "10");
  assert.equal((await api("POST", `sales/${one.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } })).status, 200);
  const dup = await api("POST", `sales/${two.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already been used/);
});

t("simultaneous claims of one transaction ID reach the provider once", async () => {
  const { cashier } = await readyCashier();
  const calls = fakeProvider({ claim: () => claimOk(10, "prov-par") });
  const sale = await newSale(cashier.token, "10");
  const results = await Promise.all(
    Array.from({ length: 5 }, () => api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } })),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(calls.claims.length, 1);
  assert.equal((await sums(sale.id)).n, 1);
});

t("a provider amount that differs is not credited and goes to review", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ claim: () => claimOk(8, "prov-short") });
  const sale = await newSale(cashier.token, "10");
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } });
  assert.equal(r.status, 409);
  assert.equal((await sums(sale.id)).n, 0);
  const [u] = await sql`select reason from farm.unmatched_provider_payments`;
  assert.equal(u.reason, "AMOUNT_MISMATCH");
});

t("a provider outage keeps the ID reserved and the payment pending", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ claim: () => "outage" });
  const sale = await newSale(cashier.token);
  const r = await api("POST", `sales/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001" } });
  assert.equal(r.status, 502);
  const [p] = await sql`select status, provider_transaction_id from farm.payments where sale_id = ${sale.id}`;
  assert.deepEqual([p.status, p.provider_transaction_id], ["PENDING", "91680001"]);
  const blocked = await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "10" } });
  assert.equal(blocked.status, 409);
});

// ---------------------------------------------------------------- reconciliation and cancel

t("managers can list and resolve unmatched payments; cashiers cannot", async () => {
  const { cashier, manager } = await readyCashier();
  await signedWebhook({ id: "e9", event: "payment.received", data: { id: "p9", amount: 25, currency: "GHS", transaction_id: "42" } });
  assert.equal((await api("GET", "payments/unmatched", { token: cashier.token })).status, 403);
  const list = await api("GET", "payments/unmatched", { token: manager.token });
  assert.equal(list.body.payments.length, 1);
  assert.equal((await api("POST", `payments/unmatched/${list.body.payments[0].id}/resolve`, { token: manager.token, json: {} })).status, 400);
  const done = await api("POST", `payments/unmatched/${list.body.payments[0].id}/resolve`, { token: manager.token, json: { note: "Refunded to payer" } });
  assert.equal(done.status, 200);
});

t("an open sale can be cancelled, but not with a payment pending", async () => {
  const { cashier } = await readyCashier();
  fakeProvider({ code: "PCLLLLLLL" });
  const sale = await newSale(cashier.token);
  await api("POST", `sales/${sale.id}/pay/momo-code`, { token: cashier.token });
  assert.equal((await api("POST", `sales/${sale.id}/cancel`, { token: cashier.token })).status, 409);
  await api("POST", `sales/${sale.id}/momo/cancel`, { token: cashier.token });
  const r = await api("POST", `sales/${sale.id}/cancel`, { token: cashier.token });
  assert.equal(r.body.status, "CANCELLED");
  assert.equal((await api("POST", `sales/${sale.id}/pay/cash`, { token: cashier.token, json: { tendered: "10" } })).status, 409);
});
