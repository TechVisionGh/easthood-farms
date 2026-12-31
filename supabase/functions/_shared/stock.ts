// Stock control. The rule that matters: nobody who records stock can also make it sellable.
//   * A manager submits a stock request (received or written off). Nothing changes yet.
//   * The CEO approves it, and only then does the quantity on hand change.
//   * Selling takes stock off, cancelling a sale puts it back. All of it is an append-only ledger.
//   * Prices belong to the CEO. Cashiers pick a product and a quantity; they never type a price.
import { audit, type Ctx } from "./audit.ts";
import type { Row, Sql } from "./db.ts";
import { BadRequest, isUniqueViolation, NotFound, RuleError } from "./errors.ts";
import { fmt, parseCents } from "./money.ts";

const MAX_QTY = 9_999_999_999; // 99,999,999.99 in hundredths

export const UNITS = ["crate", "tray", "piece", "bird", "bag", "kg", "carton", "each"];

/** Quantity in hundredths. Must be positive. */
export function positiveQty(value: unknown, what = "quantity"): number {
  const cents = parseCents(value);
  if (cents === null || cents <= 0) throw new BadRequest(`Enter a ${what} greater than zero.`);
  if (cents > MAX_QTY) throw new BadRequest(`That ${what} is too large.`);
  return cents;
}

export async function onHand(q: Sql, productId: number): Promise<number> {
  const [r] = await q`select coalesce(sum(delta), 0)::text as n from farm.stock_movements where product_id = ${productId}`;
  return parseCents(r.n) ?? 0;
}

const productJson = (p: Row, available: number) => ({
  id: p.id, name: p.name, unit: p.unit, price: fmt(parseCents(p.price) ?? 0),
  low_level: fmt(parseCents(p.low_level) ?? 0), active: p.is_active,
  available: fmt(available), low: available <= (parseCents(p.low_level) ?? 0),
});

/** Cashiers only see active products that are in stock; managers and the CEO see everything. */
export async function listProducts(q: Sql, forCashier: boolean): Promise<Row[]> {
  const rows = await q`
    select p.*, coalesce((select sum(delta) from farm.stock_movements m where m.product_id = p.id), 0)::text as on_hand
    from farm.products p ${forCashier ? q`where p.is_active` : q``} order by p.name`;
  return rows
    .map((p) => productJson(p, parseCents(p.on_hand) ?? 0))
    .filter((p) => !forCashier || parseCents(p.available)! > 0);
}

/** Low-stock alerts for active products, using the same ledger balances as the till.
 * A zero threshold disables the alert; sold-out products with a positive threshold are included.
 * This function never changes stock or prices.
 */
export async function lowStockAlerts(q: Sql): Promise<Row[]> {
  const products = await listProducts(q, false);
  return products
    .filter((p) => p.active && (parseCents(p.low_level) ?? 0) > 0 &&
      (parseCents(p.available) ?? 0) <= (parseCents(p.low_level) ?? 0))
    .map((p) => ({
      id: p.id, name: p.name, unit: p.unit, available: p.available,
      low_level: p.low_level, status: (parseCents(p.available) ?? 0) <= 0 ? "OUT_OF_STOCK" : "LOW_STOCK",
    }));
}

function cleanName(v: unknown): string {
  const name = String(v ?? "").trim();
  if (name.length < 2 || name.length > 80) throw new BadRequest("Give the product a name of 2 to 80 characters.");
  return name;
}
function cleanUnit(v: unknown): string {
  const unit = String(v ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z ]{0,19}$/.test(unit)) throw new BadRequest("Enter the unit, for example crate, tray or bird.");
  return unit;
}
function cleanPrice(v: unknown): number {
  const c = parseCents(v);
  if (c === null || c <= 0 || c > MAX_QTY) throw new BadRequest("Enter a price greater than zero.");
  return c;
}
function cleanLow(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  const c = parseCents(v);
  if (c === null || c < 0 || c > MAX_QTY) throw new BadRequest("The low stock level must be zero or more.");
  return c;
}

export async function createProduct(q: Sql, ceo: { id: number }, b: Row, ctx: Ctx): Promise<number> {
  const name = cleanName(b.name);
  try {
    const [row] = await q`insert into farm.products (name, unit, price, low_level, created_by)
      values (${name}, ${cleanUnit(b.unit)}, ${fmt(cleanPrice(b.price))}, ${fmt(cleanLow(b.low_level))}, ${ceo.id}) returning id`;
    await audit(q, ceo.id, "product.created", { targetType: "Product", targetId: row.id, detail: { name, price: b.price }, ctx });
    return row.id;
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A product with that name already exists.");
    throw e;
  }
}

export async function updateProduct(q: Sql, ceo: { id: number }, id: number, b: Row, ctx: Ctx): Promise<void> {
  const [old] = await q`select * from farm.products where id = ${id}`;
  if (!old) throw new NotFound();
  const name = b.name === undefined ? old.name : cleanName(b.name);
  const unit = b.unit === undefined ? old.unit : cleanUnit(b.unit);
  const price = b.price === undefined ? old.price : fmt(cleanPrice(b.price));
  const low = b.low_level === undefined ? old.low_level : fmt(cleanLow(b.low_level));
  const active = b.active === undefined ? old.is_active : b.active === true;
  try {
    await q`update farm.products set name = ${name}, unit = ${unit}, price = ${price}, low_level = ${low},
            is_active = ${active} where id = ${id}`;
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A product with that name already exists.");
    throw e;
  }
  await audit(q, ceo.id, "product.updated", {
    targetType: "Product", targetId: id, detail: { old_price: String(old.price), new_price: String(price), active }, ctx,
  });
}

// ---------------------------------------------------------------- requests

const KINDS = ["RECEIVE", "WRITE_OFF"];

const requestJson = (r: Row) => ({
  id: r.id, product_id: r.product_id, product: r.product, unit: r.unit, kind: r.kind,
  quantity: fmt(parseCents(r.quantity) ?? 0),
  approved_quantity: r.approved_quantity === null ? null : fmt(parseCents(r.approved_quantity) ?? 0),
  note: r.note, record_date: String(r.record_date instanceof Date ? r.record_date.toISOString().slice(0, 10) : r.record_date), status: r.status, submitted_by: r.submitter, submitted_at: new Date(r.submitted_at).toISOString(),
  decided_by: r.decider ?? null, decided_at: r.decided_at ? new Date(r.decided_at).toISOString() : null,
  decision_note: r.decision_note,
});

/** A day the entry is about. Defaults to today, cannot be in the future, and cannot be more than 31 days back. */
export function entryDate(v: unknown): string {
  const today = new Date().toISOString().slice(0, 10);
  const d = String(v ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(new Date(`${d}T00:00:00Z`).getTime()) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) {
    throw new BadRequest("Dates must look like 2026-10-22.");
  }
  if (d > today) throw new BadRequest("The date cannot be in the future.");
  if ((new Date(today).getTime() - new Date(d).getTime()) / 86_400_000 > 31) throw new BadRequest("Entries can be dated up to 31 days back.");
  return d;
}

/** A manager's request waits for the CEO. A CEO's own entry is approved on the spot and recorded as theirs. */
export async function submitRequest(q: Sql, user: { id: number; role: string }, b: Row, ctx: Ctx): Promise<number> {
  const kind = String(b.kind ?? "");
  if (!KINDS.includes(kind)) throw new BadRequest("Choose whether stock was received or written off.");
  const qty = positiveQty(b.quantity);
  const note = String(b.note ?? "").trim().slice(0, 300);
  if (kind === "WRITE_OFF" && !note) throw new BadRequest("Say why the stock is being written off (broken, died, stolen, spoiled).");
  const productId = Number(b.product_id);
  const [product] = Number.isInteger(productId) ? await q`select id from farm.products where id = ${productId}` : [];
  if (!product) throw new BadRequest("Choose a product from the list.");
  const date = entryDate(b.date);
  const [row] = await q`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by, record_date)
    values (${productId}, ${kind}, ${fmt(qty)}, ${note}, ${user.id}, ${date}) returning id`;
  await audit(q, user.id, "stock.requested", {
    targetType: "StockRequest", targetId: row.id, detail: { kind, quantity: fmt(qty), product_id: productId }, ctx,
  });
  if (user.role === "CEO") await approveRequest(q, user, row.id, undefined, ctx);
  return row.id;
}

export async function listRequests(q: Sql, user: { id: number; role: string }): Promise<Row[]> {
  const mine = user.role !== "CEO";
  const rows = await q`
    select r.*, p.name as product, p.unit, s.username as submitter, d.username as decider
    from farm.stock_requests r
    join farm.products p on p.id = r.product_id
    join farm.employees s on s.id = r.submitted_by
    left join farm.employees d on d.id = r.decided_by
    where (${!mine} or r.submitted_by = ${user.id})
      and (r.status = 'PENDING' or r.decided_at > now() - interval '30 days')
    order by (r.status = 'PENDING') desc, r.submitted_at desc limit 200`;
  return rows.map(requestJson);
}

// ---------------------------------------------------------------- eggs from the daily record

// The production manager records the day's eggs once, in the daily flock record. When the CEO approves it,
// the large, medium and small eggs go into the stock of the matching egg products by themselves, so nobody
// types the same eggs twice. Cracked eggs are not sellable and are left out.
const EGGS_PER: Record<string, number> = { crate: 30, tray: 30, piece: 1, each: 1 };
const UNIT_ORDER = ["crate", "tray", "piece", "each"];
const SIZE_OF: Record<string, string> = { gl: "large", gm: "medium", gs: "small" };
/** The egg product for one size: a name with "egg" and the size (never "extra large" for large), in a unit we can count in eggs. */
export function eggProductFor(products: Row[], size: string): Row | null {
  const fits = products.filter((p) => {
    const n = String(p.name).toLowerCase();
    if (!/\begg/.test(n) || !new RegExp(`\\b${size}\\b`).test(n)) return false;
    if (size === "large" && /\bextra[\s-]*large\b|\bx-?large\b|\bxl\b/.test(n)) return false;
    return EGGS_PER[String(p.unit).toLowerCase()] !== undefined;
  });
  fits.sort((a, b) => UNIT_ORDER.indexOf(String(a.unit).toLowerCase()) - UNIT_ORDER.indexOf(String(b.unit).toLowerCase()) || Number(a.id) - Number(b.id));
  return fits[0] ?? null;
}
/** Inside the approval transaction. grades holds egg counts in hundredths. Returns what was added and what had no product. */
export async function eggsIntoStock(t: Sql, r: Row, grades: { gl: number; gm: number; gs: number }, actorId: number, ctx: Ctx): Promise<{ added: Row[]; missing: string[] }> {
  const products = await t`select id, name, unit from farm.products where is_active order by id`;
  const added: Row[] = [], missing: string[] = [];
  for (const key of ["gl", "gm", "gs"] as const) {
    const eggs = grades[key] || 0;
    if (eggs <= 0) continue;
    const size = SIZE_OF[key];
    const p = eggProductFor(products, size);
    if (!p) { missing.push(size); continue; }
    const qty = Math.round(eggs / EGGS_PER[String(p.unit).toLowerCase()]);
    if (qty <= 0) continue;
    await t`select id from farm.products where id = ${p.id} for update`;
    const note = `${size[0].toUpperCase()}${size.slice(1)} eggs from the daily record of ${r.flock_name || "a flock"} (${Math.round(eggs / 100)} eggs)`;
    const [req] = await t`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by, record_date, status, decided_by, decided_at, approved_quantity)
      values (${p.id}, 'RECEIVE', ${fmt(qty)}, ${note}, ${r.submitted_by}, ${r.record_date}, 'APPROVED', ${actorId}, now(), ${fmt(qty)}) returning id`;
    const [m] = await t`insert into farm.stock_movements (product_id, delta, reason, request_id, actor_id, note, effective_date)
      values (${p.id}, ${fmt(qty)}, 'RECEIVED', ${req.id}, ${actorId}, ${note}, ${r.record_date}) returning id`;
    await audit(t, actorId, "stock.from_eggs", {
      targetType: "StockRequest", targetId: req.id, detail: { flock_request: r.id, size, eggs: fmt(eggs), quantity: fmt(qty), unit: p.unit, movement: String(m.id) }, ctx,
    });
    added.push({ product: p.name, quantity: fmt(qty), unit: p.unit });
  }
  return { added, missing };
}

/** Moves the quantity on hand. The product row is locked so two approvals cannot both spend the same stock. */
export async function approveRequest(q: Sql, ceo: { id: number }, id: number, counted: unknown, ctx: Ctx): Promise<void> {
  await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const [r] = await t`select * from farm.stock_requests where id = ${id} for update`;
    if (!r) throw new NotFound();
    if (r.status !== "PENDING") throw new RuleError("That request has already been decided.");
    await t`select id from farm.products where id = ${r.product_id} for update`;
    const asked = parseCents(r.quantity) ?? 0;
    const qty = counted === undefined || counted === null || counted === "" ? asked : positiveQty(counted, "counted quantity");
    let delta = qty;
    if (r.kind === "WRITE_OFF") {
      if (qty > (await onHand(t, r.product_id))) throw new RuleError("That is more than the stock on hand.");
      delta = -qty;
    }
    const [m] = await t`insert into farm.stock_movements (product_id, delta, reason, request_id, actor_id, note, effective_date)
      values (${r.product_id}, ${fmt(delta)}, ${r.kind === "RECEIVE" ? "RECEIVED" : "WRITE_OFF"}, ${id}, ${ceo.id}, ${r.note}, ${r.record_date}) returning id`;
    await t`update farm.stock_requests set status = 'APPROVED', decided_by = ${ceo.id}, decided_at = now(),
            approved_quantity = ${fmt(qty)} where id = ${id}`;
    await audit(t, ceo.id, "stock.approved", {
      targetType: "StockRequest", targetId: id,
      detail: { requested: fmt(asked), approved: fmt(qty), movement: String(m.id) }, ctx,
    });
  });
}

export async function rejectRequest(q: Sql, ceo: { id: number }, id: number, note: string, ctx: Ctx, ownOnly = false): Promise<void> {
  const reason = note.trim().slice(0, 300);
  if (!reason) throw new BadRequest("Give a short reason so the manager knows what to fix.");
  const [row] = await q`update farm.stock_requests set status = 'REJECTED', decided_by = ${ceo.id}, decided_at = now(),
      decision_note = ${reason} where id = ${id} and status = 'PENDING' and (${!ownOnly} or submitted_by = ${ceo.id}) returning id`;
  if (!row) throw new RuleError("That request has already been decided or does not exist.");
  await audit(q, ceo.id, ownOnly ? "stock.withdrawn" : "stock.rejected", { targetType: "StockRequest", targetId: id, ctx });
}

// ---------------------------------------------------------------- selling

export interface SaleLine { productId: number; name: string; quantity: number; unitPrice: number }

/** Resolves cashier input (product and quantity only) into priced lines and takes the stock off. Caller holds a transaction. */
export async function reserveForSale(q: Sql, rawItems: Row[]): Promise<SaleLine[]> {
  const wanted = new Map<number, number>();
  for (const raw of rawItems) {
    const id = Number(raw.product_id);
    if (!Number.isInteger(id)) throw new RuleError("Choose each item from the product list.");
    const qty = positiveQty(raw.quantity);
    wanted.set(id, (wanted.get(id) ?? 0) + qty);
  }
  if (wanted.size === 0) throw new RuleError("Add at least one item.");
  const ids = [...wanted.keys()].sort((a, b) => a - b); // fixed order avoids deadlocks
  const lines: SaleLine[] = [];
  for (const id of ids) {
    const [p] = await q`select * from farm.products where id = ${id} for update`;
    if (!p || !p.is_active) throw new RuleError("One of the items is no longer on sale.");
    const qty = wanted.get(id)!;
    const have = await onHand(q, id);
    if (qty > have) throw new RuleError(`Only ${fmt(have)} ${p.unit} of ${p.name} in stock.`);
    lines.push({ productId: id, name: p.name, quantity: qty, unitPrice: parseCents(p.price) ?? 0 });
  }
  return lines;
}

export async function takeForSale(q: Sql, saleId: number, line: SaleLine, actorId: number): Promise<void> {
  await q`insert into farm.stock_movements (product_id, delta, reason, sale_id, actor_id)
    values (${line.productId}, ${fmt(-line.quantity)}, 'SALE', ${saleId}, ${actorId})`;
}

/** A cancelled sale gives its stock back, once. */
export async function returnSaleStock(q: Sql, saleId: number, actorId: number): Promise<void> {
  const items = await q`select product_id, sum(quantity)::text as qty from farm.sale_items
    where sale_id = ${saleId} and product_id is not null group by product_id`;
  for (const i of items) {
    await q`insert into farm.stock_movements (product_id, delta, reason, sale_id, actor_id)
      values (${i.product_id}, ${fmt(parseCents(i.qty) ?? 0)}, 'SALE_CANCELLED', ${saleId}, ${actorId})`;
  }
}

// ---------------------------------------------------------------- daily production record

/** Opening, received, written off, sold and closing for every product on one day. Opening is worked out, never typed. */
export async function dailyStock(q: Sql, dateInput: unknown): Promise<Row[]> {
  const today = new Date().toISOString().slice(0, 10);
  const d = String(dateInput ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequest("Dates must look like 2026-10-22.");
  const rows = await q`
    select p.id, p.name, p.unit, p.is_active,
      coalesce(sum(m.delta) filter (where m.effective_date < ${d}), 0)::text as opening,
      coalesce(sum(m.delta) filter (where m.effective_date = ${d} and m.reason = 'RECEIVED'), 0)::text as received,
      coalesce(-sum(m.delta) filter (where m.effective_date = ${d} and m.reason = 'WRITE_OFF'), 0)::text as written_off,
      coalesce(-sum(m.delta) filter (where m.effective_date = ${d} and m.reason in ('SALE', 'SALE_CANCELLED')), 0)::text as sold,
      coalesce(sum(m.delta) filter (where m.effective_date <= ${d}), 0)::text as closing
    from farm.products p left join farm.stock_movements m on m.product_id = p.id
    where p.is_active group by p.id order by p.name`;
  const pending = await q`select product_id, kind, sum(quantity)::text as qty from farm.stock_requests
    where status = 'PENDING' and record_date = ${d} group by product_id, kind`;
  return rows.map((r) => {
    const wait = (kind: string) => parseCents(pending.find((x) => x.product_id === r.id && x.kind === kind)?.qty ?? "0") ?? 0;
    return {
      id: r.id, name: r.name, unit: r.unit, date: d,
      opening: fmt(parseCents(r.opening) ?? 0), received: fmt(parseCents(r.received) ?? 0),
      written_off: fmt(parseCents(r.written_off) ?? 0), sold: fmt(parseCents(r.sold) ?? 0),
      closing: fmt(parseCents(r.closing) ?? 0),
      waiting_received: fmt(wait("RECEIVE")), waiting_written_off: fmt(wait("WRITE_OFF")),
    };
  });
}

/** One daily sheet: a quantity per product, entered as open fields. Each non-empty number becomes a request for the CEO. */
export async function submitProduction(q: Sql, user: { id: number; role: string }, b: Row, ctx: Ctx): Promise<number> {
  if (!Array.isArray(b.lines)) throw new BadRequest("Send the lines of the daily record.");
  const date = entryDate(b.date);
  const note = String(b.note ?? "").trim().slice(0, 300);
  const jobs: Row[] = [];
  for (const raw of b.lines as Row[]) {
    const productId = Number(raw?.product_id);
    for (const [field, kind] of [["received", "RECEIVE"], ["written_off", "WRITE_OFF"]] as const) {
      const text = String(raw?.[field] ?? "").trim();
      if (text === "" || parseCents(text) === 0) continue;
      jobs.push({ product_id: productId, kind, quantity: text, note: kind === "WRITE_OFF" ? (note || "Broken or lost (daily record)") : note, date });
    }
  }
  if (jobs.length === 0) throw new BadRequest("Enter at least one quantity.");
  jobs.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === "RECEIVE" ? -1 : 1)); // receipts first, so a CEO can write off what was just added
  for (const j of jobs) {
    positiveQty(j.quantity);
    const [ok] = await q`select id from farm.products where id = ${j.product_id}`;
    if (!ok) throw new BadRequest("Choose products from the list.");
  }
  for (const j of jobs) await submitRequest(q, user, j, ctx);
  return jobs.length;
}
