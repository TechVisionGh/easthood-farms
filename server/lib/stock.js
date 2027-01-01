// Stock control. Whoever records stock cannot also make it sellable: a manager submits a request, the
// CEO approves it, and only then does the quantity on hand change. Selling takes stock off; cancelling a
// sale puts it back. All of it is an append-only ledger. Prices belong to the CEO. Ported to MySQL.
import { audit } from "./audit.js";
import { BadRequest, isUniqueViolation, NotFound, RuleError } from "./errors.js";
import { fmt, parseCents } from "./money.js";

const MAX_QTY = 9_999_999_999; // 99,999,999.99 in hundredths

export const UNITS = ["crate", "tray", "piece", "bird", "bag", "kg", "carton", "each"];

export function positiveQty(value, what = "quantity") {
  const cents = parseCents(value);
  if (cents === null || cents <= 0) throw new BadRequest(`Enter a ${what} greater than zero.`);
  if (cents > MAX_QTY) throw new BadRequest(`That ${what} is too large.`);
  return cents;
}

export async function onHand(q, productId) {
  const [r] = await q`select coalesce(sum(delta), 0) as n from farm.stock_movements where product_id = ${productId}`;
  return parseCents(r.n) ?? 0;
}

// Egg crates and trays contain 30 pieces. Round each movement back to whole eggs
// before summing so separately rounded flock receipts cannot accumulate display drift.
const eggCrateProduct = (p) => /\begg/i.test(p.name) && ["crate", "tray"].includes(String(p.unit).toLowerCase());
const eggCount = (p, value) => eggCrateProduct(p) ? Number(value ?? 0) : null;

const productJson = (p, available) => ({
  id: p.id, name: p.name, unit: p.unit, price: fmt(parseCents(p.price) ?? 0),
  low_level: fmt(parseCents(p.low_level) ?? 0), active: p.is_active,
  available: fmt(available), available_eggs: eggCount(p, p.on_hand_eggs), low: available <= (parseCents(p.low_level) ?? 0),
});

/** Cashiers see only active products that are in stock; managers and the CEO see everything. */
export async function listProducts(q, forCashier) {
  const rows = forCashier
    ? await q`select p.*, coalesce((select sum(delta) from farm.stock_movements m where m.product_id = p.id), 0) as on_hand,
                coalesce((select sum(round(m.delta * 30)) from farm.stock_movements m where m.product_id = p.id), 0) as on_hand_eggs
              from farm.products p where p.is_active = 1 order by p.name`
    : await q`select p.*, coalesce((select sum(delta) from farm.stock_movements m where m.product_id = p.id), 0) as on_hand,
                coalesce((select sum(round(m.delta * 30)) from farm.stock_movements m where m.product_id = p.id), 0) as on_hand_eggs
              from farm.products p order by p.name`;
  return rows
    .map((p) => productJson(p, parseCents(p.on_hand) ?? 0))
    .filter((p) => !forCashier || (parseCents(p.available) ?? 0) > 0);
}

export async function lowStockAlerts(q) {
  const products = await listProducts(q, false);
  return products
    .filter((p) => p.active && (parseCents(p.low_level) ?? 0) > 0 && (parseCents(p.available) ?? 0) <= (parseCents(p.low_level) ?? 0))
    .map((p) => ({
      id: p.id, name: p.name, unit: p.unit, available: p.available, available_eggs: p.available_eggs, low_level: p.low_level,
      status: (parseCents(p.available) ?? 0) <= 0 ? "OUT_OF_STOCK" : "LOW_STOCK",
    }));
}

function cleanName(v) {
  const name = String(v ?? "").trim();
  if (name.length < 2 || name.length > 80) throw new BadRequest("Give the product a name of 2 to 80 characters.");
  return name;
}
function cleanUnit(v) {
  const unit = String(v ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z ]{0,19}$/.test(unit)) throw new BadRequest("Enter the unit, for example crate, tray or bird.");
  return unit;
}
function cleanPrice(v) {
  const c = parseCents(v);
  if (c === null || c <= 0 || c > MAX_QTY) throw new BadRequest("Enter a price greater than zero.");
  return c;
}
function cleanLow(v) {
  if (v === undefined || v === null || v === "") return 0;
  const c = parseCents(v);
  if (c === null || c < 0 || c > MAX_QTY) throw new BadRequest("The low stock level must be zero or more.");
  return c;
}

export async function createProduct(q, ceo, b, ctx) {
  const name = cleanName(b.name);
  try {
    const [row] = await q`insert into farm.products (name, unit, price, low_level, created_by)
      values (${name}, ${cleanUnit(b.unit)}, ${fmt(cleanPrice(b.price))}, ${fmt(cleanLow(b.low_level))}, ${ceo.id}) returning id`;
    await audit(q, ceo.id, "product.created", { targetType: "Product", targetId: row.id, detail: { name, price: b.price }, ctx });
    await tryReconcileEggStock(q);
    return row.id;
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A product with that name already exists.");
    throw e;
  }
}

export async function updateProduct(q, ceo, id, b, ctx) {
  const [old] = await q`select * from farm.products where id = ${id}`;
  if (!old) throw new NotFound();
  const name = b.name === undefined ? old.name : cleanName(b.name);
  const unit = b.unit === undefined ? old.unit : cleanUnit(b.unit);
  const price = b.price === undefined ? old.price : fmt(cleanPrice(b.price));
  const low = b.low_level === undefined ? old.low_level : fmt(cleanLow(b.low_level));
  const active = b.active === undefined ? old.is_active : b.active === true;
  try {
    await q`update farm.products set name = ${name}, unit = ${unit}, price = ${price}, low_level = ${low}, is_active = ${active} where id = ${id}`;
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A product with that name already exists.");
    throw e;
  }
  await audit(q, ceo.id, "product.updated", {
    targetType: "Product", targetId: id, detail: { old_price: String(old.price), new_price: String(price), active }, ctx,
  });
  await tryReconcileEggStock(q);
}

// ---------------------------------------------------------------- requests

const KINDS = ["RECEIVE", "WRITE_OFF"];

const isoDay = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

const requestJson = (r) => ({
  id: r.id, product_id: r.product_id, product: r.product, unit: r.unit, kind: r.kind,
  quantity: fmt(parseCents(r.quantity) ?? 0),
  approved_quantity: r.approved_quantity === null ? null : fmt(parseCents(r.approved_quantity) ?? 0),
  note: r.note, record_date: isoDay(r.record_date), status: r.status, submitted_by: r.submitter,
  submitted_at: new Date(r.submitted_at).toISOString(),
  decided_by: r.decider ?? null, decided_at: r.decided_at ? new Date(r.decided_at).toISOString() : null,
  decision_note: r.decision_note,
});

/** A day an entry is about. Defaults to today, cannot be in the future, and at most 31 days back. */
export function entryDate(v) {
  const today = new Date().toISOString().slice(0, 10);
  const d = String(v ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(new Date(`${d}T00:00:00Z`).getTime()) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) {
    throw new BadRequest("Dates must look like 2026-10-22.");
  }
  if (d > today) throw new BadRequest("The date cannot be in the future.");
  if ((new Date(today).getTime() - new Date(d).getTime()) / 86_400_000 > 31) throw new BadRequest("Entries can be dated up to 31 days back.");
  return d;
}

export async function submitRequest(q, user, b, ctx) {
  const kind = String(b.kind ?? "");
  if (!KINDS.includes(kind)) throw new BadRequest("Choose whether stock was received or written off.");
  const qty = positiveQty(b.quantity);
  const note = String(b.note ?? "").trim().slice(0, 300);
  if (kind === "WRITE_OFF" && !note) throw new BadRequest("Say why the stock is being written off (broken, died, stolen, spoiled).");
  const productId = Number(b.product_id);
  const [product] = Number.isInteger(productId) ? await q`select id from farm.products where id = ${productId}` : [];
  if (!product) throw new BadRequest("Choose a product from the list.");
  const date = entryDate(b.date);
  // Production managers submit for approval. Only the General Manager or owner may
  // apply stock directly, in the same transaction as recording the request.
  const autoApply = user.role === "CEO" || user.role === "DEVELOPER";
  return await q.begin(async (t) => {
    const [row] = await t`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by, record_date)
      values (${productId}, ${kind}, ${fmt(qty)}, ${note}, ${user.id}, ${date}) returning id`;
    await audit(t, user.id, "stock.requested", {
      targetType: "StockRequest", targetId: row.id, detail: { kind, quantity: fmt(qty), product_id: productId }, ctx,
    });
    if (autoApply) {
      await t`select id from farm.products where id = ${productId} for update`;
      await applyRequest(t, { id: row.id, product_id: productId, kind, quantity: fmt(qty), note, record_date: date }, undefined, user.id, ctx);
    }
    return row.id;
  });
}

export async function listRequests(q, user) {
  const mine = user.role !== "CEO" && user.role !== "DEVELOPER";
  const rows = await q`
    select r.*, p.name as product, p.unit, s.username as submitter, d.username as decider
    from farm.stock_requests r
    join farm.products p on p.id = r.product_id
    join farm.employees s on s.id = r.submitted_by
    left join farm.employees d on d.id = r.decided_by
    where (${!mine} or r.submitted_by = ${user.id})
      and (r.status = 'PENDING' or r.decided_at > now() - interval 30 day)
    order by (r.status = 'PENDING') desc, r.submitted_at desc limit 200`;
  return rows.map(requestJson);
}

/** Turns an approved request into a stock movement, inside an existing transaction. The product row
 *  must already be locked for update by the caller. */
async function applyRequest(t, r, counted, actorId, ctx) {
  const asked = parseCents(r.quantity) ?? 0;
  const qty = counted === undefined || counted === null || counted === "" ? asked : positiveQty(counted, "counted quantity");
  let delta = qty;
  if (r.kind === "WRITE_OFF") {
    if (qty > (await onHand(t, r.product_id))) throw new RuleError("That is more than the stock on hand.");
    delta = -qty;
  }
  const [m] = await t`insert into farm.stock_movements (product_id, delta, reason, request_id, actor_id, note, effective_date)
    values (${r.product_id}, ${fmt(delta)}, ${r.kind === "RECEIVE" ? "RECEIVED" : "WRITE_OFF"}, ${r.id}, ${actorId}, ${r.note}, ${isoDay(r.record_date)}) returning id`;
  await t`update farm.stock_requests set status = 'APPROVED', decided_by = ${actorId}, decided_at = now(),
          approved_quantity = ${fmt(qty)} where id = ${r.id}`;
  await audit(t, actorId, "stock.approved", {
    targetType: "StockRequest", targetId: r.id, detail: { requested: fmt(asked), approved: fmt(qty), movement: String(m.id) }, ctx,
  });
}

// ---------------------------------------------------------------- eggs from the daily record

// The production manager records the day's eggs once, in the daily flock record. When the CEO approves it,
// the large, medium and small eggs go into the stock of the matching egg products by themselves, so nobody
// types the same eggs twice. Cracked eggs are not sellable and are left out.
const EGGS_PER = { crate: 30, tray: 30, piece: 1, each: 1 };
const UNIT_ORDER = ["crate", "tray", "piece", "each"];
const SIZE_OF = { gl: "large", gm: "medium", gs: "small" };
/** The egg product for one size: a name with "egg" and the size (never "extra large" for large), in a unit we can count in eggs. */
export function eggProductFor(products, size) {
  const fits = products.filter((p) => {
    const n = String(p.name).toLowerCase();
    if (/\b(cracked|broken|damaged)\b/.test(n) || !/\begg/.test(n) || !new RegExp(`\\b${size}\\b`).test(n)) return false;
    if (size === "large" && /\bextra[\s-]*large\b|\bx-?large\b|\bxl\b/.test(n)) return false;
    return EGGS_PER[String(p.unit).toLowerCase()] !== undefined;
  });
  fits.sort((a, b) => UNIT_ORDER.indexOf(String(a.unit).toLowerCase()) - UNIT_ORDER.indexOf(String(b.unit).toLowerCase()) || a.id - b.id);
  return fits[0] || null;
}
/** Inside the approval transaction. grades holds egg counts in hundredths ({ gl, gm, gs }). Returns what was added and what had no product. */
export async function eggsIntoStock(t, r, grades, actorId, ctx) {
  const products = await t`select id, name, unit from farm.products where is_active = 1 order by id`;
  const added = [], missing = [];
  for (const key of ["gl", "gm", "gs"]) {
    const eggs = grades[key] || 0;
    if (eggs <= 0) continue;
    const size = SIZE_OF[key];
    const p = eggProductFor(products, size);
    if (!p) { missing.push(size); continue; }
    const [locked] = await t`select id, name, unit, is_active from farm.products where id = ${p.id} for update`;
    if (!locked?.is_active || !eggProductFor([locked], size)) { missing.push(size); continue; }
    const posted = await postEggReceipt(t, r, size, locked, eggs, actorId, ctx);
    if (posted) added.push(posted);
  }
  for (const size of missing) await audit(t, actorId, "stock.egg_pending", {
    targetType: "FlockRequest", targetId: r.id, detail: { size }, ctx,
  });
  return { added, missing };
}

async function postEggReceipt(t, r, size, p, eggs, actorId, ctx, reconciled = false) {
  const qty = Math.round(eggs / EGGS_PER[String(p.unit).toLowerCase()]);
  if (qty <= 0) return null;
    const note = `${size[0].toUpperCase()}${size.slice(1)} eggs from the daily record of ${r.flock_name || "a flock"} (${Math.round(eggs / 100)} eggs)`;
    const [req] = await t`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by, record_date, status, decided_by, decided_at, approved_quantity)
      values (${p.id}, 'RECEIVE', ${fmt(qty)}, ${note}, ${r.submitted_by}, ${isoDay(r.record_date)}, 'APPROVED', ${actorId}, now(), ${fmt(qty)}) returning id`;
    const [m] = await t`insert into farm.stock_movements (product_id, delta, reason, request_id, actor_id, note, effective_date)
      values (${p.id}, ${fmt(qty)}, 'RECEIVED', ${req.id}, ${actorId}, ${note}, ${isoDay(r.record_date)}) returning id`;
    await audit(t, actorId, "stock.from_eggs", {
      targetType: "StockRequest", targetId: req.id, detail: { flock_request: r.id, size, eggs: fmt(eggs), quantity: fmt(qty), unit: p.unit, movement: String(m.id), reconciled }, ctx,
    });
  return { product: p.name, quantity: fmt(qty), unit: p.unit };
}

/** Replay only unposted approved grades, never existing receipts. The flock request
 * lock serializes retries and corrections. Legacy receipts without audit evidence
 * are deliberately held for review if stock was loaded manually or the product
 * predates approval. Every recovered movement retains the record's original date. */
export async function reconcileApprovedEggStock(q) {
  const result = { added: [], blocked: [], missing: [] };
  const candidates = await q`select r.id from farm.flock_requests r join farm.flocks f on f.id=r.flock_id
    where r.status='APPROVED' and f.removed_at is null and r.decided_by is not null
      and ((r.eggs_large>0 and not exists (select 1 from farm.audit_events a
        where a.action in ('stock.from_eggs','stock.egg_correction') and a.target_type='StockRequest' and a.created_at>=r.submitted_at
          and json_unquote(json_extract(a.detail,'$.flock_request'))=cast(r.id as char) and json_unquote(json_extract(a.detail,'$.size'))='large'))
        or (r.eggs_medium>0 and not exists (select 1 from farm.audit_events a
        where a.action in ('stock.from_eggs','stock.egg_correction') and a.target_type='StockRequest' and a.created_at>=r.submitted_at
          and json_unquote(json_extract(a.detail,'$.flock_request'))=cast(r.id as char) and json_unquote(json_extract(a.detail,'$.size'))='medium'))
        or (r.eggs_small>0 and not exists (select 1 from farm.audit_events a
        where a.action in ('stock.from_eggs','stock.egg_correction') and a.target_type='StockRequest' and a.created_at>=r.submitted_at
          and json_unquote(json_extract(a.detail,'$.flock_request'))=cast(r.id as char) and json_unquote(json_extract(a.detail,'$.size'))='small')))
    order by r.record_date, r.id`;
  for (const { id } of candidates) {
    const changes = await q.begin(async t => {
      const out = { added: [], blocked: [], missing: [] };
      const [r] = await t`select r.*, f.name as flock_name from farm.flock_requests r
        join farm.flocks f on f.id=r.flock_id where r.id=${id} and r.status='APPROVED'
          and f.removed_at is null for update`;
      if (!r || !r.decided_by) return out;
      const [approval] = await t`select id, created_at from farm.audit_events where action='flock.approved'
        and target_type='FlockRequest' and target_id=${String(id)} and created_at>=${r.submitted_at}
        order by id limit 1`;
      if (!approval) return out;
      const links = await t`select action, json_unquote(json_extract(detail,'$.size')) as size
        from farm.audit_events where created_at>=${r.submitted_at} and
        ((action in ('stock.from_eggs','stock.egg_correction') and target_type='StockRequest'
          and json_unquote(json_extract(detail,'$.flock_request'))=${String(id)})
         or (action='stock.egg_pending' and target_type='FlockRequest' and target_id=${String(id)}))`;
      const grades = [["large",r.eggs_large],["medium",r.eggs_medium],["small",r.eggs_small]]
        .filter(([size,eggs]) => (parseCents(eggs) ?? 0)>0 && !links.some(l=>l.size===size && l.action!=="stock.egg_pending"));
      if (!grades.length) return out;
      const products = await t`select id,name,unit,is_active,created_at from farm.products order by id`;
      for (const [size, value] of grades) {
        const p = eggProductFor(products.filter(p=>p.is_active),size);
        if (!p) { out.missing.push({ id,size }); continue; }
        const matches = products.filter(p=>eggProductFor([p],size));
        let uncertain = false;
        // Lock every matching product in ID order before checking manual receipts.
        for (const match of matches) {
          const [locked] = await t`select id,name,unit,is_active,created_at from farm.products where id=${match.id} for update`;
          if (!locked || locked.unit!==match.unit || locked.name!==match.name || locked.is_active!==match.is_active) { uncertain=true; break; }
          const [manual] = await t`select m.id from farm.stock_movements m where m.product_id=${match.id}
            and m.reason='RECEIVED' and not exists (select 1 from farm.audit_events a
              where a.target_type='StockRequest' and a.target_id=cast(m.request_id as char)
                and a.action in ('stock.from_eggs','stock.egg_correction')) limit 1`;
          if (manual) uncertain=true;
        }
        const explicitlyPending = links.some(l=>l.size===size && l.action==="stock.egg_pending");
        if (uncertain || (!explicitlyPending && new Date(p.created_at)<new Date(approval.created_at))) {
          out.blocked.push({ id,size, reason:"Existing or manually loaded stock needs review" }); continue;
        }
        const posted = await postEggReceipt(t,r,size,p,parseCents(value),r.decided_by,null,true);
        if (posted) out.added.push({ id,size,...posted });
      }
      return out;
    });
    for (const key of Object.keys(result)) result[key].push(...changes[key]);
  }
  return result;
}

// Product creation already succeeded if the reconciliation fails transiently.
// A periodic retry on the server will finish the work without a duplicate product.
export async function tryReconcileEggStock(q) {
  try { return await reconcileApprovedEggStock(q); }
  catch (error) { console.error("Egg stock reconciliation deferred:", error.message); return null; }
}


/** Correct graded stock using the original receipt's audited product and unit. Never
 * replay the old receipt, and never change an existing movement or a completed sale. */
export async function correctEggStock(t, r, oldGrades, newGrades, actorId, reason, ctx) {
  const changes = [];
  for (const key of ["gl", "gm", "gs"]) {
    if (oldGrades[key] === newGrades[key]) continue;
    const size = SIZE_OF[key];
    // The original approval and every correction record the actual stock-request ID.
    const links = await t`select m.product_id, m.delta, p.unit, p.name,
        json_unquote(json_extract(a.detail, '$.unit')) as original_unit
      from farm.audit_events a join farm.stock_movements m on cast(a.target_id as unsigned) = m.request_id
      join farm.products p on p.id = m.product_id
      where a.action in ('stock.from_eggs', 'stock.egg_correction')
        and a.target_type = 'StockRequest'
        and json_unquote(json_extract(a.detail, '$.flock_request')) = ${String(r.id)}
        and json_unquote(json_extract(a.detail, '$.size')) = ${size}`;
    let product;
    if (links.length) {
      product = { id: links[0].product_id, name: links[0].name, unit: links[0].unit };
      if (links.some(l => l.product_id !== product.id || l.original_unit !== product.unit))
        throw new RuleError("The original egg product or unit has changed. Review the stock before correcting this record.");
    } else {
      // Previously unposted grades are not safe to guess at (they may have been loaded manually).
      if (oldGrades[key] > 0) throw new RuleError("The original " + size + " egg stock receipt could not be verified. Review the stock before correcting that grade.");
      const products = await t`select id, name, unit from farm.products where is_active = 1 order by id`;
      product = eggProductFor(products, size);
      if (!product) throw new RuleError("Set up an egg product for " + size + " eggs before correcting this record.");
    }
    const previous = links.reduce((n, l) => n + (parseCents(l.delta) ?? 0), 0);
    const next = Math.round(newGrades[key] / EGGS_PER[product.unit]);
    if (!Number.isSafeInteger(next)) throw new RuleError("The egg product unit is not supported.");
    const delta = next - previous;
    if (delta) changes.push({ product, delta, size, previous, next });
  }
  // Lock in product-ID order, consistently with stock/sales writers.
  for (const id of [...new Set(changes.map(c => c.product.id))].sort((a,b) => a-b)) {
    const [locked] = await t`select id, unit from farm.products where id = ${id} for update`;
    if (!locked || changes.some(c=>c.product.id===id && c.product.unit!==locked.unit))
      throw new RuleError("The egg product changed. Refresh and try again.");
  }
  const date = isoDay(r.record_date);
  for (const id of [...new Set(changes.map(c => c.product.id))]) {
    const delta = changes.filter(c => c.product.id === id).reduce((n,c) => n+c.delta,0);
    const rows = await t`select effective_date, sum(delta) as n from farm.stock_movements where product_id = ${id}
      group by effective_date order by effective_date`;
    let balance = 0;
    let atDate = 0;
    for (const row of rows) {
      balance += parseCents(row.n) ?? 0;
      if (isoDay(row.effective_date) <= date) atDate = balance;
      if (isoDay(row.effective_date) >= date && balance + delta < 0)
        throw new RuleError("This correction would make historical stock negative. Review sales and stock first.");
    }
    if (atDate + delta < 0 || balance + delta < 0) throw new RuleError("This correction would make current stock negative. Review sales and stock first.");
  }
  for (const { product, delta, size, previous, next } of changes) {
    const kind = delta > 0 ? "RECEIVE" : "WRITE_OFF";
    const note = ("Correction of daily record #" + r.id + " (" + size + " eggs): " + reason).slice(0,300);
    const [req] = await t`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by, record_date, status, decided_by, decided_at, approved_quantity)
      values (${product.id}, ${kind}, ${fmt(Math.abs(delta))}, ${note}, ${actorId}, ${date}, 'APPROVED', ${actorId}, now(), ${fmt(Math.abs(delta))}) returning id`;
    const [m] = await t`insert into farm.stock_movements (product_id, delta, reason, request_id, actor_id, note, effective_date)
      values (${product.id}, ${fmt(delta)}, ${delta > 0 ? "RECEIVED" : "WRITE_OFF"}, ${req.id}, ${actorId}, ${note}, ${date}) returning id`;
    await audit(t, actorId, "stock.egg_correction", { targetType: "StockRequest", targetId: req.id,
      detail: { flock_request: r.id, size, unit: product.unit, previous: fmt(previous), corrected: fmt(next), delta: fmt(delta), movement: String(m.id) }, ctx });
  }
  return { adjusted: changes.map(c => ({ product: c.product.name, quantity: fmt(c.delta), unit: c.product.unit })) };
}

export async function approveRequest(q, ceo, id, counted, ctx) {
  await q.begin(async (t) => {
    const [r] = await t`select * from farm.stock_requests where id = ${id} for update`;
    if (!r) throw new NotFound();
    if (r.status !== "PENDING") throw new RuleError("That request has already been decided.");
    await t`select id from farm.products where id = ${r.product_id} for update`;
    await applyRequest(t, r, counted, ceo.id, ctx);
  });
}

export async function rejectRequest(q, ceo, id, note, ctx, ownOnly = false) {
  const reason = note.trim().slice(0, 300);
  if (!reason) throw new BadRequest("Give a short reason so the manager knows what to fix.");
  const res = await q.exec`update farm.stock_requests set status = 'REJECTED', decided_by = ${ceo.id}, decided_at = now(),
      decision_note = ${reason} where id = ${id} and status = 'PENDING' and (${!ownOnly} or submitted_by = ${ceo.id})`;
  if (!res.affectedRows) throw new RuleError("That request has already been decided or does not exist.");
  await audit(q, ceo.id, ownOnly ? "stock.withdrawn" : "stock.rejected", { targetType: "StockRequest", targetId: id, ctx });
}

// ---------------------------------------------------------------- selling

/** Resolves cashier input (product and quantity only) into priced lines and takes the stock off. Caller holds a transaction. */
export async function reserveForSale(q, rawItems) {
  const wanted = new Map();
  for (const raw of rawItems) {
    const id = Number(raw.product_id);
    if (!Number.isInteger(id)) throw new RuleError("Choose each item from the product list.");
    const qty = positiveQty(raw.quantity);
    wanted.set(id, (wanted.get(id) ?? 0) + qty);
  }
  if (wanted.size === 0) throw new RuleError("Add at least one item.");
  const ids = [...wanted.keys()].sort((a, b) => a - b); // fixed order avoids deadlocks
  const lines = [];
  for (const id of ids) {
    const [p] = await q`select * from farm.products where id = ${id} for update`;
    if (!p || !p.is_active) throw new RuleError("One of the items is no longer on sale.");
    const qty = wanted.get(id);
    const have = await onHand(q, id);
    if (qty > have) throw new RuleError(`Only ${fmt(have)} ${p.unit} of ${p.name} in stock.`);
    lines.push({ productId: id, name: p.name, quantity: qty, unitPrice: parseCents(p.price) ?? 0 });
  }
  return lines;
}

export async function takeForSale(q, saleId, line, actorId) {
  await q`insert into farm.stock_movements (product_id, delta, reason, sale_id, actor_id)
    values (${line.productId}, ${fmt(-line.quantity)}, 'SALE', ${saleId}, ${actorId})`;
}

export async function returnSaleStock(q, saleId, actorId) {
  const items = await q`select product_id, sum(quantity) as qty from farm.sale_items
    where sale_id = ${saleId} and product_id is not null group by product_id`;
  for (const i of items) {
    await q`insert into farm.stock_movements (product_id, delta, reason, sale_id, actor_id)
      values (${i.product_id}, ${fmt(parseCents(i.qty) ?? 0)}, 'SALE_CANCELLED', ${saleId}, ${actorId})`;
  }
}

// ---------------------------------------------------------------- daily production record

export async function dailyStock(q, dateInput) {
  const today = new Date().toISOString().slice(0, 10);
  const d = String(dateInput ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequest("Dates must look like 2026-10-22.");
  const rows = await q`
    select p.id, p.name, p.unit, p.is_active,
      coalesce(sum(case when m.effective_date < ${d} then m.delta else 0 end), 0) as opening,
      coalesce(sum(case when m.effective_date = ${d} and m.reason = 'RECEIVED' then m.delta else 0 end), 0) as received,
      coalesce(-sum(case when m.effective_date = ${d} and m.reason = 'WRITE_OFF' then m.delta else 0 end), 0) as written_off,
      coalesce(-sum(case when m.effective_date = ${d} and m.reason in ('SALE', 'SALE_CANCELLED') then m.delta else 0 end), 0) as sold,
      coalesce(sum(case when m.effective_date <= ${d} then m.delta else 0 end), 0) as closing,
      coalesce(sum(case when m.effective_date < ${d} then round(m.delta * 30) else 0 end), 0) as opening_eggs,
      coalesce(sum(case when m.effective_date = ${d} and m.reason = 'RECEIVED' then round(m.delta * 30) else 0 end), 0) as received_eggs,
      coalesce(-sum(case when m.effective_date = ${d} and m.reason = 'WRITE_OFF' then round(m.delta * 30) else 0 end), 0) as written_off_eggs,
      coalesce(-sum(case when m.effective_date = ${d} and m.reason in ('SALE', 'SALE_CANCELLED') then round(m.delta * 30) else 0 end), 0) as sold_eggs,
      coalesce(sum(case when m.effective_date <= ${d} then round(m.delta * 30) else 0 end), 0) as closing_eggs
    from farm.products p left join farm.stock_movements m on m.product_id = p.id
    where p.is_active = 1 group by p.id order by p.name`;
  const pending = await q`select product_id, kind, sum(quantity) as qty from farm.stock_requests
    where status = 'PENDING' and record_date = ${d} group by product_id, kind`;
  return rows.map((r) => {
    const wait = (kind) => parseCents(pending.find((x) => x.product_id === r.id && x.kind === kind)?.qty ?? "0") ?? 0;
    return {
      id: r.id, name: r.name, unit: r.unit, date: d,
      opening: fmt(parseCents(r.opening) ?? 0), received: fmt(parseCents(r.received) ?? 0),
      written_off: fmt(parseCents(r.written_off) ?? 0), sold: fmt(parseCents(r.sold) ?? 0),
      closing: fmt(parseCents(r.closing) ?? 0),
      opening_eggs: eggCount(r, r.opening_eggs), received_eggs: eggCount(r, r.received_eggs),
      written_off_eggs: eggCount(r, r.written_off_eggs), sold_eggs: eggCount(r, r.sold_eggs), closing_eggs: eggCount(r, r.closing_eggs),
      waiting_received: fmt(wait("RECEIVE")), waiting_written_off: fmt(wait("WRITE_OFF")),
    };
  });
}

export async function submitProduction(q, user, b, ctx) {
  if (!Array.isArray(b.lines)) throw new BadRequest("Send the lines of the daily record.");
  const date = entryDate(b.date);
  const note = String(b.note ?? "").trim().slice(0, 300);
  const jobs = [];
  for (const raw of b.lines) {
    const productId = Number(raw?.product_id);
    for (const [field, kind] of [["received", "RECEIVE"], ["written_off", "WRITE_OFF"]]) {
      const text = String(raw?.[field] ?? "").trim();
      if (text === "" || parseCents(text) === 0) continue;
      jobs.push({ product_id: productId, kind, quantity: text, note: kind === "WRITE_OFF" ? (note || "Broken or lost (daily record)") : note, date });
    }
  }
  if (jobs.length === 0) throw new BadRequest("Enter at least one quantity.");
  jobs.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === "RECEIVE" ? -1 : 1)); // receipts first
  for (const j of jobs) {
    positiveQty(j.quantity);
    const [ok] = await q`select id from farm.products where id = ${j.product_id}`;
    if (!ok) throw new BadRequest("Choose products from the list.");
  }
  for (const j of jobs) await submitRequest(q, user, j, ctx);
  return jobs.length;
}
