// Credit sales, expenditure, the daily production record and the new reports.
import assert from "node:assert/strict";
import { api, makePerson, readyCashier, resetDatabase, sql, stockedProduct } from "./helpers.ts";
import { setFetcher } from "../functions/_shared/payclaim.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

const creditSale = (token: string, product_id: number, quantity = "1", extra: Record<string, unknown> = {}) =>
  api("POST", "sales", { token, json: { items: [{ product_id, quantity }], credit: true, customer_name: "Auntie Efua", customer_phone: "0244000111", ...extra } });

t("a credit sale needs the customer, takes stock, and leaves the balance owed", async () => {
  const { cashier } = await readyCashier();
  const eggs = await stockedProduct("60", "Medium crate", "20");
  assert.equal((await creditSale(cashier.token, eggs, "1", { customer_name: "", customer_phone: "" })).status, 409);
  assert.equal((await creditSale(cashier.token, eggs, "1", { customer_phone: "abc" })).status, 409);
  const r = await creditSale(cashier.token, eggs, "5");
  assert.equal(r.status, 201);
  assert.equal(r.body.status, "CREDIT");
  assert.equal(r.body.total, "300.00");
  assert.equal(r.body.outstanding, "300.00");
  assert.equal((await api("GET", "products", { token: cashier.token })).body.products[0].available, "15.00");
  // A credit sale does not block clocking out.
  assert.equal((await api("POST", "shift/clock-out", { token: cashier.token, json: {} })).status, 200);
});

t("a cashier can mix sizes in one sale", async () => {
  const { cashier } = await readyCashier();
  const small = await stockedProduct("40", "Small crate");
  const medium = await stockedProduct("50", "Medium crate");
  const r = await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id: small, quantity: "3" }, { product_id: medium, quantity: "5" }] } });
  assert.equal(r.status, 201);
  assert.equal(r.body.total, "370.00");
  assert.equal(r.body.items.length, 2);
});

t("credit is paid in parts by any cashier on shift, then the sale is paid", async () => {
  const { cashier, manager } = await readyCashier();
  const { cashier: other } = await readyCashier(manager);
  const eggs = await stockedProduct("100", "Large crate");
  const sale = (await creditSale(cashier.token, eggs, "3")).body; // 300
  const over = await api("POST", `credit/${sale.id}/pay/cash`, { token: other.token, json: { amount: "400" } });
  assert.equal(over.status, 409);
  const part = await api("POST", `credit/${sale.id}/pay/cash`, { token: other.token, json: { amount: "120.50" } });
  assert.equal(part.status, 200);
  assert.equal(part.body.outstanding, "179.50");
  assert.equal(part.body.status, "CREDIT");
  const rest = await api("POST", `credit/${sale.id}/pay/cash`, { token: cashier.token, json: { amount: "179.50" } });
  assert.equal(rest.body.status, "PAID");
  assert.equal((await api("POST", `credit/${sale.id}/pay/cash`, { token: cashier.token, json: { amount: "1" } })).status, 409);
  assert.equal((await api("GET", "credit", { token: cashier.token })).body.sales.length, 0);
});

t("a credit balance can be paid by Mobile Money claim for a chosen amount", async () => {
  const { cashier } = await readyCashier();
  const eggs = await stockedProduct("100", "Large crate");
  const sale = (await creditSale(cashier.token, eggs, "2")).body; // 200
  setFetcher((_u, init) => {
    const sent = JSON.parse(String(init?.body));
    assert.equal(sent.amount, 75);
    return Promise.resolve(new Response(JSON.stringify({
      claimed: true, payment: { id: "pp-1", amount: 75, currency: "GHS", transaction_id: "91680001", network: "MTN", payer_name: "Efua" },
    }), { status: 200 }));
  });
  const r = await api("POST", `credit/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680001", amount: "75" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.outstanding, "125.00");
  assert.equal((await api("POST", `credit/${sale.id}/pay/momo-claim`, { token: cashier.token, json: { transaction_id: "91680002", amount: "500" } })).status, 409);
});

t("credit lists: search works, managers see only their own cashiers", async () => {
  const { cashier, manager } = await readyCashier();
  const { cashier: stranger } = await readyCashier();
  const ceo = await makePerson("CEO");
  const eggs = await stockedProduct("10", "Crate");
  await creditSale(cashier.token, eggs, "1", { customer_name: "Kojo Mensah" });
  await creditSale(stranger.token, eggs, "1", { customer_name: "Ama Boateng" });
  assert.equal((await api("GET", "credit", { token: manager.token })).body.sales.length, 1);
  assert.equal((await api("GET", "credit", { token: ceo.token })).body.sales.length, 2);
  assert.equal((await api("GET", "credit?q=ama", { token: cashier.token })).body.sales.length, 1);
  assert.equal((await api("GET", "credit?q=0244000", { token: ceo.token })).body.sales.length, 2);
  const theirs = (await api("GET", "credit", { token: ceo.token })).body.sales.find((s: any) => s.customer_name === "Ama Boateng");
  assert.equal((await api("GET", `credit/${theirs.id}`, { token: manager.token })).status, 404);
});

t("expenses: managers record, the CEO voids with a reason, nothing is deleted", async () => {
  const ceo = await makePerson("CEO");
  const m1 = await makePerson("MANAGER");
  const m2 = await makePerson("MANAGER");
  const cashier = (await readyCashier(m1)).cashier;
  assert.equal((await api("POST", "expenses", { token: cashier.token, json: { category: "Feed", amount: "10" } })).status, 403);
  const opts = (await api("GET", "expenses/options", { token: m1.token })).body;
  assert.equal(opts.categories.length, 9);
  assert.ok(opts.feed_items.includes("Soya Meal"));
  assert.equal((await api("POST", "expenses", { token: m1.token, json: { category: "Nonsense", amount: "10" } })).status, 400);
  assert.equal((await api("POST", "expenses", { token: m1.token, json: { category: "Feed", amount: "0" } })).status, 400);
  assert.equal((await api("POST", "expenses", { token: m1.token, json: { category: "Salary", amount: "500" } })).status, 400); // needs who was paid
  const a = await api("POST", "expenses", { token: m1.token, json: { category: "feed", item: "maize", quantity: "20", amount: "1500", payee: "Kofi Traders" } });
  assert.equal(a.status, 201);
  await api("POST", "expenses", { token: m2.token, json: { category: "Fuel", amount: "200" } });
  assert.equal((await api("GET", "expenses", { token: m1.token })).body.expenses.length, 1);
  const all = (await api("GET", "expenses", { token: ceo.token })).body.expenses;
  assert.equal(all.length, 2);
  assert.equal(all.find((x: any) => x.category === "Feed").item, "Maize");
  assert.equal((await api("POST", `expenses/${a.body.id}/void`, { token: m1.token, json: { reason: "x" } })).status, 403);
  assert.equal((await api("POST", `expenses/${a.body.id}/void`, { token: ceo.token, json: {} })).status, 400);
  assert.equal((await api("POST", `expenses/${a.body.id}/void`, { token: ceo.token, json: { reason: "Duplicate" } })).status, 200);
  const [n] = await sql`select count(*)::int as n from farm.expenses`;
  assert.equal(n.n, 2);
});

t("the CEO's daily stock record fills in the opening balance by itself and counts at once", async () => {
  const ceo = await makePerson("CEO");
  const mgr = await makePerson("MANAGER");
  const small = (await api("POST", "products", { token: ceo.token, json: { name: "Small", unit: "crate", price: "40" } })).body.id;
  const large = (await api("POST", "products", { token: ceo.token, json: { name: "Large", unit: "crate", price: "60" } })).body.id;
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  // Yesterday: 2,000 small received and approved.
  const y = await api("POST", "stock/production", { token: ceo.token, json: { date: day(1), lines: [{ product_id: small, received: "2000" }, { product_id: large, received: "" }] } });
  assert.equal(y.status, 201);
  assert.equal(y.body.count, 1);

  // Today the opening is already there; the manager only types what happened today.
  const view = (await api("GET", `stock/daily?date=${day(0)}`, { token: mgr.token })).body.products;
  assert.equal(view.find((p: any) => p.name === "Small").opening, "2000.00");
  assert.equal(view.find((p: any) => p.name === "Large").opening, "0.00");
  const t1 = await api("POST", "stock/production", { token: ceo.token, json: { date: day(0), note: "Morning", lines: [
    { product_id: small, received: "300", written_off: "12" }, { product_id: large, received: "150" } ] } });
  assert.equal(t1.body.count, 3);
  // The CEO's own record counts at once: nothing waits.
  assert.equal((await api("GET", "stock/requests", { token: ceo.token })).body.requests.filter((x: any) => x.status === "PENDING").length, 0);
  const done = (await api("GET", `stock/daily?date=${day(0)}`, { token: mgr.token })).body.products.find((p: any) => p.name === "Small");
  assert.deepEqual([done.opening, done.received, done.written_off, done.closing], ["2000.00", "300.00", "12.00", "2288.00"]);
  // Tomorrow's opening is today's closing.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const next = (await api("GET", `stock/daily?date=${tomorrow}`, { token: mgr.token })).body.products.find((p: any) => p.name === "Small");
  assert.equal(next.opening, "2288.00");
  assert.equal((await api("POST", "stock/production", { token: ceo.token, json: { date: tomorrow, lines: [{ product_id: small, received: "1" }] } })).status, 400);
  assert.equal((await api("POST", "stock/production", { token: ceo.token, json: { lines: [{ product_id: small, received: "" }] } })).status, 400);
});

t("reports: credit owed, expenses, summary balance and daily sheet", async () => {
  const ceo = await makePerson("CEO");
  const { cashier, manager } = await readyCashier();
  const eggs = await stockedProduct("100", "Large crate", "50");
  const sale = (await creditSale(cashier.token, eggs, "3")).body;           // 300 on credit
  await api("POST", `credit/${sale.id}/pay/cash`, { token: cashier.token, json: { amount: "100" } });
  const cash = await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id: eggs, quantity: "2" }] } });
  await api("POST", `sales/${cash.body.id}/pay/cash`, { token: cashier.token, json: { tendered: "200" } });
  await api("POST", "expenses", { token: manager.token, json: { category: "Fuel", amount: "50" } });
  await api("POST", "expenses", { token: manager.token, json: { category: "Feed", item: "Maize", amount: "30" } });

  const text = async (path: string, tok = manager.token) => (await (await api("GET", path, { token: tok })).res.clone().text());
  const credit = await text("reports/credit");
  assert.match(credit, /Auntie Efua/);
  assert.match(credit, /TOTAL OWED,,,,,,,,200\.00/);
  const summary = await text("reports/summary");
  assert.match(summary, /Total received,300\.00/);
  assert.match(summary, /Credit sales value \(not yet money\),300\.00/);
  assert.match(summary, /CREDIT STILL OWED TO THE FARM \(all dates\),200\.00/);
  assert.match(summary, /Total spent,80\.00/);
  assert.match(summary, /BALANCE \(received minus spent\),220\.00/);
  assert.match(await text("reports/expenses"), /TOTAL \(not counting voided\),,,,,80\.00/);
  assert.match(await text("reports/daily"), /Large crate,tray,/);
  // Another manager does not see this team's money.
  const other = await makePerson("MANAGER");
  assert.match(await text("reports/summary", other.token), /Total received,0\.00/);
  assert.equal((await api("GET", "reports/summary", { token: ceo.token })).status, 200);
});

t("cashier receipts follow payment date, unpaid till sales stay separate, daily sheets cannot truncate", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  const product_id = await stockedProduct("30", "Report balance item", "10");
  const make = () => api("POST", "sales", { token: cashier.token, json: { items: [{ product_id, quantity: "1" }] } });
  const prior = (await make()).body;
  await api("POST", `sales/${prior.id}/pay/cash`, { token: cashier.token, json: { tendered: "30" } });
  await sql`update farm.sales set created_at = now() - interval '1 day' where id = ${prior.id}`;
  await make();
  const cashiers = await api("GET", "reports/cashiers", { token: ceo.token });
  assert.equal(cashiers.status, 200);
  assert.match(await cashiers.res.clone().text(), /,0,0,1,30\.00,0\.00,30\.00/);
  const summary = await api("GET", "reports/summary", { token: ceo.token });
  const csv = await summary.res.clone().text();
  assert.match(csv, /Paid-at-till sales value,0\.00/);
  assert.match(csv, /Unpaid till sales value,30\.00/);
  assert.match(csv, /BALANCE \(received minus spent\),30\.00/);
  const from = new Date(Date.now() - 62 * 86400000).toISOString().slice(0, 10);
  for (const report of ["daily", "flocks"]) assert.equal((await api("GET", `reports/${report}?from=${from}`, { token: ceo.token })).status, 400);
});
