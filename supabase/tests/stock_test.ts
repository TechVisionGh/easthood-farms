// Stock control: managers can only ask, the CEO approves, only approved stock sells, prices are the CEO's.
import assert from "node:assert/strict";
import { handler } from "../functions/api/handler.ts";
import { api, makePerson, readyCashier, resetDatabase, sql } from "./helpers.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

async function setup() {
  const ceo = await makePerson("CEO");
  const { cashier, manager } = await readyCashier();
  const p = await api("POST", "products", { token: ceo.token, json: { name: "Eggs", unit: "crate", price: "60", low_level: "5" } });
  assert.equal(p.status, 201);
  return { ceo, cashier, manager, product: p.body.id as number };
}

const sellOne = (token: string, product_id: number, quantity = "1") =>
  api("POST", "sales", { token, json: { items: [{ product_id, quantity }] } });

t("an old pending manager stock request still changes nothing until the CEO approves it", async () => {
  const { ceo, cashier, manager, product } = await setup();
  // Requests sent before the change still wait for the CEO.
  const [r] = await sql`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by)
    values (${product}, 'RECEIVE', 20, 'Morning collection', ${manager.id}) returning id`;
  assert.deepEqual((await api("GET", "products", { token: cashier.token })).body.products, []);
  assert.equal((await sellOne(cashier.token, product)).status, 409);

  for (const tok of [manager.token, cashier.token]) {
    assert.equal((await api("POST", `stock/requests/${r.id}/approve`, { token: tok, json: {} })).status, 403);
    assert.equal((await api("POST", `stock/requests/${r.id}/reject`, { token: tok, json: { note: "x" } })).status, 403);
  }
  assert.equal((await api("POST", `stock/requests/${r.id}/approve`, { token: ceo.token, json: { quantity: "18" } })).status, 200);
  assert.equal((await api("POST", `stock/requests/${r.id}/approve`, { token: ceo.token, json: {} })).status, 409);
  assert.equal((await api("GET", "products", { token: cashier.token })).body.products[0].available, "18.00");
  assert.equal((await sellOne(cashier.token, product, "2")).status, 201);
  assert.equal((await api("GET", "products", { token: manager.token })).body.products[0].available, "16.00");
});

t("only the CEO records stock or changes prices; the manager's eggs come from the daily record", async () => {
  const { manager, cashier, product, ceo } = await setup();
  for (const tok of [manager.token, cashier.token]) {
    assert.equal((await api("POST", "stock/requests", { token: tok, json: { product_id: product, kind: "RECEIVE", quantity: "5" } })).status, 403);
    assert.equal((await api("POST", "stock/production", { token: tok, json: { lines: [{ product_id: product, received: "5" }] } })).status, 403);
    assert.equal((await api("POST", `products/${product}`, { token: tok, json: { price: "1" } })).status, 403);
    assert.equal((await api("POST", "products", { token: tok, json: { name: "Free", unit: "bag", price: "1" } })).status, 403);
  }
  const [n] = await sql`select count(*)::int as n from farm.stock_movements`;
  assert.equal(n.n, 0);
  assert.equal((await api("POST", `products/${product}`, { token: ceo.token, json: { price: "65" } })).status, 200);
});

t("the CEO's own stock record counts at once, and a rejected old request adds nothing", async () => {
  const { ceo, manager, product } = await setup();
  const a = await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "28" } });
  assert.equal(a.status, 201);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products[0].available, "28.00");

  const [b] = await sql`insert into farm.stock_requests (product_id, kind, quantity, submitted_by)
    values (${product}, 'RECEIVE', 50, ${manager.id}) returning id`;
  assert.equal((await api("POST", `stock/requests/${b.id}/reject`, { token: ceo.token, json: {} })).status, 400);
  assert.equal((await api("POST", `stock/requests/${b.id}/reject`, { token: ceo.token, json: { note: "Count again" } })).status, 200);
  assert.equal((await api("POST", `stock/requests/${b.id}/approve`, { token: ceo.token, json: {} })).status, 409);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products[0].available, "28.00");
  const mine = (await api("GET", "stock/requests", { token: manager.token })).body.requests;
  assert.equal(mine.find((r: any) => r.id === b.id).decision_note, "Count again");
});

t("write offs need a reason and cannot exceed stock", async () => {
  const { ceo, product } = await setup();
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "10" } }); // CEO entry: instant
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "WRITE_OFF", quantity: "2" } })).status, 400);
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "WRITE_OFF", quantity: "50", note: "Lost" } })).status, 409);
  assert.equal((await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "WRITE_OFF", quantity: "2", note: "Broken in transit" } })).status, 201);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products[0].available, "8.00");
});

t("selling takes stock off, you cannot oversell, and cancelling gives it back once", async () => {
  const { ceo, cashier, product } = await setup();
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "3" } });
  const over = await sellOne(cashier.token, product, "4");
  assert.equal(over.status, 409);
  assert.match(over.body.error, /Only 3\.00 crate/);
  const sale = await sellOne(cashier.token, product, "3");
  assert.equal(sale.status, 201);
  assert.equal(sale.body.total, "180.00");
  assert.equal((await sellOne(cashier.token, product, "1")).status, 409); // sold out
  assert.equal((await api("POST", `sales/${sale.body.id}/cancel`, { token: cashier.token })).status, 200);
  assert.equal((await api("POST", `sales/${sale.body.id}/cancel`, { token: cashier.token })).status, 409);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products[0].available, "3.00");
});

t("two cashiers racing for the last stock: only one wins", async () => {
  const { ceo, cashier, manager, product } = await setup();
  const { cashier: other } = await readyCashier(manager);
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "1" } });
  const results = await Promise.all([sellOne(cashier.token, product), sellOne(other.token, product)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await api("GET", "products", { token: ceo.token })).body.products[0].available, "0.00");
});

t("the price changes with the CEO's list, old sales keep their price, inactive products stop selling", async () => {
  const { ceo, cashier, product } = await setup();
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "10" } });
  const first = await sellOne(cashier.token, product);
  await api("POST", `products/${product}`, { token: ceo.token, json: { price: "70" } });
  const second = await sellOne(cashier.token, product);
  assert.equal(first.body.total, "60.00");
  assert.equal(second.body.total, "70.00");
  assert.equal((await api("GET", `sales/${first.body.id}`, { token: cashier.token })).body.total, "60.00");
  await api("POST", `products/${product}`, { token: ceo.token, json: { active: false } });
  assert.equal((await sellOne(cashier.token, product)).status, 409);
  assert.deepEqual((await api("GET", "products", { token: cashier.token })).body.products, []);
});

t("the stock ledger cannot be edited or deleted", async () => {
  const { ceo, product } = await setup();
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "10" } });
  await assert.rejects(() => sql`update farm.stock_movements set delta = 999`);
  await assert.rejects(() => sql`delete from farm.stock_movements`);
});

t("reports: managers see only their cashiers, CSV is safe, downloads are audited", async () => {
  const { ceo, cashier, manager, product } = await setup();
  const { cashier: stranger } = await readyCashier(); // another manager's team
  await api("POST", "stock/requests", { token: ceo.token, json: { product_id: product, kind: "RECEIVE", quantity: "10", note: "=HYPERLINK(1)" } });
  await sellOne(cashier.token, product);
  await sellOne(stranger.token, product, "2");

  const mine = await api("GET", "reports/sales", { token: manager.token });
  assert.equal(mine.status, 200);
  assert.match(mine.res.headers.get("content-type")!, /text\/csv/);
  const text = await mine.res.clone().text();
  assert.equal(text.split("\r\n").filter(Boolean).length, 2); // header + one line
  const all = await (await api("GET", "reports/sales", { token: ceo.token })).res.clone().text();
  assert.equal(all.split("\r\n").filter(Boolean).length, 3);

  const moves = await (await api("GET", "reports/movements", { token: manager.token })).res.clone().text();
  assert.ok(moves.includes("'=HYPERLINK(1)"), "formulas are neutralised");
  assert.match(await (await api("GET", "reports/stock", { token: manager.token })).res.clone().text(), /Eggs,crate,60\.00,7\.00/);
  assert.equal((await api("GET", "reports/cashiers", { token: manager.token })).status, 200);
  assert.equal((await api("GET", "reports/payroll", { token: manager.token })).status, 404);
  assert.equal((await api("GET", "reports/sales", { token: cashier.token })).status, 403);
  const [n] = await sql`select count(*)::int as n from farm.audit_events where action = 'report.downloaded'`;
  assert.ok(n.n >= 4);

  const old = await handler(new Request("http://localhost/api/v1/reports/sales?from=2020-01-01&to=2020-01-02", {
    headers: { Authorization: `Bearer ${ceo.token}` },
  }));
  assert.equal((await old.text()).split("\r\n").filter(Boolean).length, 1);
  const bad = await handler(new Request("http://localhost/api/v1/reports/sales?from=nope", { headers: { Authorization: `Bearer ${ceo.token}` } }));
  assert.equal(bad.status, 400);
});
