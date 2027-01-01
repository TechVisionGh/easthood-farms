// Birds on the farm. A flock starts with a placement (set by the CEO). Every later change (deaths, culls,
// birds sold, birds added) is a manager's request that the CEO approves. Birds on hand = the sum of the ledger,
// so the opening count for any day is worked out, never typed.
import { audit, type Ctx } from "./audit.ts";
import type { Row, Sql } from "./db.ts";
import { BadRequest, isUniqueViolation, NotFound, RuleError } from "./errors.ts";
import { fmt, parseCents } from "./money.ts";
import { eggsIntoStock, entryDate } from "./stock.ts";
import { getFlockPrices } from "./settings.ts";

const MAX_BIRDS = 5_000_000;
const EGGS_PER_CRATE = 30;
const MAX_EGG_CENTS = 99_999_900;
const GRADE_KEYS = ["eggs_large", "eggs_medium", "eggs_small", "eggs_cracked"];


function count(v: unknown, what: string): number {
  if (v === undefined || v === null || String(v).trim() === "") return 0;
  const s = String(v).trim();
  if (!/^\d{1,7}$/.test(s)) throw new BadRequest(`${what} must be a whole number, like 12.`);
  const n = Number(s);
  if (n > MAX_BIRDS) throw new BadRequest(`${what} is too large.`);
  return n;
}

function isoDay(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
}

function eggGrade(v: unknown): number {
  if (v === undefined || v === null || String(v).trim() === "") return 0;
  const text = String(v).trim();
  if (!/^\d{1,6}(?:\.0+)?$/.test(text)) throw new BadRequest("Enter whole individual eggs, for example 120. A crate contains 30 eggs.");
  const c = parseCents(text);
  if (c === null || c < 0 || c > MAX_EGG_CENTS) throw new BadRequest("Egg count is too large.");
  return c;
}

export async function birdsOnHand(q: Sql, flockId: number): Promise<number> {
  const [r] = await q`select coalesce(sum(delta), 0)::int as n from farm.flock_movements where flock_id = ${flockId}`;
  return r.n;
}

export async function listFlocks(q: Sql): Promise<Row[]> {
  const rows = await q`
    select f.*, coalesce((select sum(delta) from farm.flock_movements m where m.flock_id = f.id), 0)::int as birds
    from farm.flocks f where f.removed_at is null order by f.is_active desc, f.name`;
  return rows.map((f) => ({ id: f.id, name: f.name, breed: f.breed, placed_date: isoDay(f.placed_date), active: f.is_active, birds: f.birds }));
}

export async function createFlock(q: Sql, ceo: { id: number }, b: Row, ctx: Ctx): Promise<number> {
  const name = String(b.name ?? "").trim();
  if (name.length < 2 || name.length > 60 || /^__removed_flock_/i.test(name)) throw new BadRequest("Give the flock a name of 2 to 60 characters, for example House 1.");
  const birds = count(b.birds, "The number of birds");
  if (birds < 1) throw new BadRequest("Enter how many birds were placed.");
  const placed = String(b.placed_date ?? "").trim() || new Date().toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(placed) || Number.isNaN(new Date(`${placed}T00:00:00Z`).getTime())) {
    throw new BadRequest("The date placed must look like 2026-10-22.");
  }
  if (placed > today) throw new BadRequest("The date placed cannot be in the future.");
  try {
    return await q.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const [f] = await t`insert into farm.flocks (name, breed, placed_date, created_by)
        values (${name}, ${String(b.breed ?? "").trim().slice(0, 60)}, ${placed}, ${ceo.id}) returning id`;
      await t`insert into farm.flock_movements (flock_id, delta, reason, effective_date, actor_id)
        values (${f.id}, ${birds}, 'PLACED', ${placed}, ${ceo.id})`;
      await audit(t, ceo.id, "flock.created", { targetType: "Flock", targetId: f.id, detail: { name, birds }, ctx });
      return f.id as number;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A flock with that name already exists.");
    throw e;
  }
}

export async function updateFlock(q: Sql, ceo: { id: number }, id: number, b: Row, ctx: Ctx): Promise<void> {
  if (b.remove === true) {
    const reason = String(b.reason ?? "").trim().slice(0, 300);
    if (!reason) throw new BadRequest("Give the reason for deleting this flock.");
    await q.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const [row] = await t`select * from farm.flocks where id = ${id} for update`;
      if (!row || row.removed_at) throw new NotFound();
      await t`update farm.flocks set is_active = false, removed_at = now(), removed_name = name,
        removed_reason = ${reason}, removed_by = ${ceo.id}, name = ${`__removed_flock_${id}`} where id = ${id}`;
      await audit(t, ceo.id, "flock.removed", { targetType: "Flock", targetId: id, detail: { name: row.name, reason }, ctx });
    });
    return;
  }
  const [f] = await q`select * from farm.flocks where id = ${id} and removed_at is null`;
  if (!f) throw new NotFound();
  const name = b.name === undefined ? f.name : String(b.name).trim();
  if (name.length < 2 || name.length > 60 || /^__removed_flock_/i.test(name)) throw new BadRequest("Give the flock a name of 2 to 60 characters.");
  const breed = b.breed === undefined ? f.breed : String(b.breed).trim().slice(0, 60);
  const active = b.active === undefined ? f.is_active : b.active === true;
  try {
    await q`update farm.flocks set name = ${name}, breed = ${breed}, is_active = ${active} where id = ${id} and removed_at is null`;
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("A flock with that name already exists.");
    throw e;
  }
  await audit(q, ceo.id, "flock.updated", { targetType: "Flock", targetId: id, detail: { active }, ctx });
}

/** One day for every active flock: opening birds, what happened, closing birds, eggs and laying rate. */
export async function flockDaily(q: Sql, dateInput: unknown): Promise<Row[]> {
  const today = new Date().toISOString().slice(0, 10);
  const date = String(dateInput ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequest("Dates must look like 2026-10-22.");
  const rows = await q`
    select f.id, f.name, f.breed,
      coalesce(sum(m.delta) filter (where m.effective_date < ${date}), 0)::int as opening,
      coalesce(-sum(m.delta) filter (where m.effective_date = ${date} and m.reason = 'DEATH'), 0)::int as deaths,
      coalesce(-sum(m.delta) filter (where m.effective_date = ${date} and m.reason = 'CULL'), 0)::int as culled,
      coalesce(-sum(m.delta) filter (where m.effective_date = ${date} and m.reason = 'SOLD'), 0)::int as sold,
      coalesce(sum(m.delta) filter (where m.effective_date = ${date} and m.reason in ('ADDED', 'PLACED')), 0)::int as added,
      coalesce(sum(m.delta) filter (where m.effective_date <= ${date}), 0)::int as closing
    from farm.flocks f left join farm.flock_movements m on m.flock_id = f.id
    where f.is_active and f.placed_date <= ${date} group by f.id order by f.name`;
  const eggs = await q`select flock_id, sum(eggs)::text as n, sum(eggs_large)::text as lg, sum(eggs_medium)::text as md,
      sum(eggs_small)::text as sm, sum(eggs_cracked)::text as ck
    from farm.flock_requests where status = 'APPROVED' and record_date = ${date} group by flock_id`;
  const waiting = await q`select flock_id from farm.flock_requests where status = 'PENDING' and record_date = ${date}`;
  return rows.map((r) => {
    const eg = eggs.find((x) => x.flock_id === r.id);
    const e = parseCents(eg?.n ?? "0") ?? 0;
    const alive = r.closing > 0 ? r.closing : 0;
    // Eggs per 100 live birds at the end of the day.
    const rate = alive > 0 && eg ? Math.round((e / 100 / alive) * 1000) / 10 : null;
    const base = r.opening + r.added;
    const mortality = base > 0 && r.deaths > 0 ? Math.round((r.deaths / base) * 1000) / 10 : 0;
    return {
      id: r.id, name: r.name, breed: r.breed, date,
      opening: r.opening, deaths: r.deaths, culled: r.culled, sold: r.sold, added: r.added, closing: r.closing,
      recorded: !!eg, eggs: fmt(e), eggs_per_crate: EGGS_PER_CRATE,
      eggs_crates: (e / 100 / EGGS_PER_CRATE).toFixed(2),
      eggs_large: fmt(parseCents(eg?.lg ?? "0") ?? 0), eggs_medium: fmt(parseCents(eg?.md ?? "0") ?? 0),
      eggs_small: fmt(parseCents(eg?.sm ?? "0") ?? 0), eggs_cracked: fmt(parseCents(eg?.ck ?? "0") ?? 0),
      laying_rate: rate === null ? "" : String(rate), production_rate: rate === null ? "" : String(rate),
      mortality: String(mortality),
      waiting: waiting.some((w) => w.flock_id === r.id),
    };
  });
}

// ---- shared helpers for feed/health/weight/profit ----
const twoDp = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

function moneyCents(v: unknown, what: string): number {
  const s = String(v ?? "").trim();
  if (s === "") return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new BadRequest(`${what} must be a number in GHS, for example 120.`);
  if (n > 100_000_000) throw new BadRequest(`${what} is too large.`);
  return Math.round(n * 100);
}

function cleanDate(v: unknown): string {
  const date = String(v ?? "").trim() || new Date().toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequest("The date must look like 2026-10-22.");
  if (date > today) throw new BadRequest("The date cannot be in the future.");
  return date;
}

async function weightGainKg(q: Sql, flockId: number, birds: number): Promise<number> {
  const rows = await q`select grams from farm.weight_entries where flock_id = ${flockId} order by record_date asc, id asc`;
  if (rows.length < 2 || birds <= 0) return 0;
  const gainPerBird = (Number(rows[rows.length - 1].grams) - Number(rows[0].grams)) / 1000;
  return gainPerBird > 0 ? gainPerBird * birds : 0;
}

// ---- feed and the feed-conversion ratio (FCR) ----
export async function recordFeed(q: Sql, user: { id: number }, flockId: number, b: Row, ctx: Ctx): Promise<number> {
  const [flock] = await q`select id, name from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const kgNum = Number(String(b.kg ?? "").trim());
  if (!Number.isFinite(kgNum) || kgNum <= 0) throw new BadRequest("Enter the feed given, in kilograms, for example 50.");
  if (kgNum > 1_000_000) throw new BadRequest("That feed amount is too large.");
  const kgCents = Math.round(kgNum * 100);
  const costCents = moneyCents(b.cost, "The feed cost");
  const date = cleanDate(b.record_date);
  return await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const [row] = await t`insert into farm.feed_entries (flock_id, record_date, kg, cost, note, recorded_by)
      values (${flockId}, ${date}, ${fmt(kgCents)}, ${fmt(costCents)}, ${String(b.note ?? "").trim().slice(0, 200)}, ${user.id}) returning id`;
    await audit(t, user.id, "feed.recorded", { targetType: "Flock", targetId: flockId, detail: { kg: fmt(kgCents), date }, ctx });
    return row.id as number;
  }) as unknown as number;
}

export async function flockFeed(q: Sql, flockId: number): Promise<Row> {
  const [flock] = await q`select id, name, breed from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const entries = await q`select id, record_date, kg, cost, note from farm.feed_entries where flock_id = ${flockId} order by record_date desc, id desc limit 100`;
  const [tot] = await q`select coalesce(sum(kg), 0)::text as kg, coalesce(sum(cost), 0)::text as cost from farm.feed_entries where flock_id = ${flockId}`;
  const [eg] = await q`select coalesce(sum(eggs), 0)::text as egg_count from farm.flock_requests where flock_id = ${flockId} and status = 'APPROVED'`;
  const birds = await birdsOnHand(q, flockId);
  const kgCents = parseCents(tot.kg) ?? 0;
  const eggCents = parseCents(eg.egg_count) ?? 0;
  const gainKg = await weightGainKg(q, flockId, birds);
  return {
    flock: { id: flock.id, name: flock.name, breed: flock.breed },
    birds,
    total_kg: fmt(kgCents),
    total_cost: fmt(parseCents(tot.cost) ?? 0),
    eggs_count: fmt(eggCents), eggs_per_crate: EGGS_PER_CRATE,
    eggs_crates: twoDp(eggCents / 100 / EGGS_PER_CRATE),
    kg_per_bird: birds > 0 ? twoDp(kgCents / 100 / birds) : "",
    kg_per_crate: eggCents > 0 ? twoDp(kgCents * EGGS_PER_CRATE / eggCents) : "",
    kg_per_kg_gain: gainKg > 0 ? twoDp(kgCents / 100 / gainKg) : "",
    entries: entries.map((e) => ({ id: Number(e.id), record_date: isoDay(e.record_date), kg: fmt(parseCents(e.kg) ?? 0), cost: fmt(parseCents(e.cost) ?? 0), note: e.note })),
  } as unknown as Row;
}

// ---- vaccination and health ----
const HEALTH_KINDS = ["VACCINE", "TREATMENT", "CHECK", "OTHER"];

export async function recordHealth(q: Sql, user: { id: number }, flockId: number, b: Row, ctx: Ctx): Promise<number> {
  const [flock] = await q`select id, name from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const kind = String(b.kind ?? "").trim().toUpperCase();
  if (!HEALTH_KINDS.includes(kind)) throw new BadRequest("Choose vaccine, treatment, check-up or other.");
  const name = String(b.name ?? "").trim();
  if ((kind === "VACCINE" || kind === "TREATMENT") && name.length < 2) throw new BadRequest("Enter the name of the vaccine or medicine.");
  const costCents = moneyCents(b.cost, "The cost");
  const date = cleanDate(b.record_date);
  let nextDue: string | null = null;
  if (String(b.next_due ?? "").trim()) {
    nextDue = String(b.next_due).trim();
    const dueDate = new Date(nextDue + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDue) || !Number.isFinite(dueDate.getTime()) || isoDay(dueDate) !== nextDue)
      throw new BadRequest("Enter a valid next-due calendar date.");
  }
  return await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const [row] = await t`insert into farm.health_events (flock_id, record_date, kind, name, cost, next_due, note, recorded_by)
      values (${flockId}, ${date}, ${kind}, ${name.slice(0, 120)}, ${fmt(costCents)}, ${nextDue}, ${String(b.note ?? "").trim().slice(0, 300)}, ${user.id}) returning id`;
    await audit(t, user.id, "health.recorded", { targetType: "Flock", targetId: flockId, detail: { kind, name, date }, ctx });
    return row.id as number;
  }) as unknown as number;
}

export async function flockHealth(q: Sql, flockId: number): Promise<Row> {
  const [flock] = await q`select id, name, breed from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const rows = await q`select h.id, h.record_date, h.kind, h.name, h.cost, h.next_due, h.note,
      case when exists (select 1 from farm.health_events n where n.flock_id=h.flock_id and n.kind=h.kind
        and lower(trim(n.name))=lower(trim(h.name)) and (n.record_date>h.record_date or (n.record_date=h.record_date and n.id>h.id))) then 0 else 1 end as latest
      from farm.health_events h where h.flock_id = ${flockId} order by h.record_date desc, h.id desc limit 100`;
  const today = new Date().toISOString().slice(0, 10);
  return {
    flock: { id: flock.id, name: flock.name, breed: flock.breed },
    events: rows.map((r) => ({
      id: Number(r.id), record_date: isoDay(r.record_date), kind: r.kind, name: r.name,
      cost: fmt(parseCents(r.cost) ?? 0), next_due: r.next_due ? isoDay(r.next_due) : "",
      due_soon: r.next_due && Number(r.latest) === 1 ? isoDay(r.next_due) <= today : false, note: r.note,
    })),
  } as unknown as Row;
}

// ---- weight and growth ----
export async function recordWeight(q: Sql, user: { id: number }, flockId: number, b: Row, ctx: Ctx): Promise<number> {
  const [flock] = await q`select id, name from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const grams = Number(String(b.grams ?? "").trim());
  if (!Number.isInteger(grams) || grams <= 0) throw new BadRequest("Enter the average weight in grams, for example 1800.");
  if (grams > 50_000) throw new BadRequest("That weight looks too large. Enter grams, for example 1800.");
  let sample = Number(String(b.sample ?? "").trim() || "1");
  if (!Number.isInteger(sample) || sample < 1) sample = 1;
  const date = cleanDate(b.record_date);
  return await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const [row] = await t`insert into farm.weight_entries (flock_id, record_date, grams, sample, note, recorded_by)
      values (${flockId}, ${date}, ${grams}, ${sample}, ${String(b.note ?? "").trim().slice(0, 200)}, ${user.id}) returning id`;
    await audit(t, user.id, "weight.recorded", { targetType: "Flock", targetId: flockId, detail: { grams, date }, ctx });
    return row.id as number;
  }) as unknown as number;
}

export async function flockWeight(q: Sql, flockId: number): Promise<Row> {
  const [flock] = await q`select id, name, breed, placed_date from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const rows = await q`select id, record_date, grams, sample, note from farm.weight_entries where flock_id = ${flockId} order by record_date asc, id asc`;
  let latest = "", first = "", gain = "", dailyGain = "";
  if (rows.length > 0) {
    const f = rows[0], l = rows[rows.length - 1];
    first = twoDp(Number(f.grams) / 1000);
    latest = twoDp(Number(l.grams) / 1000);
    const gainKg = (Number(l.grams) - Number(f.grams)) / 1000;
    gain = twoDp(gainKg);
    const days = Math.max(1, Math.round((new Date(isoDay(l.record_date)).getTime() - new Date(isoDay(f.record_date)).getTime()) / 86400000));
    if (rows.length > 1 && gainKg > 0) dailyGain = String(Math.round((gainKg * 1000) / days));
  }
  return {
    flock: { id: flock.id, name: flock.name, breed: flock.breed },
    latest_kg: latest, first_kg: first, gain_kg: gain, daily_gain_g: dailyGain,
    entries: rows.slice().reverse().map((r) => ({
      id: Number(r.id), record_date: isoDay(r.record_date), grams: Number(r.grams),
      kg: twoDp(Number(r.grams) / 1000), sample: Number(r.sample), note: r.note,
    })),
  } as unknown as Row;
}

// ---- per-flock profit ----
export async function flockProfit(q: Sql, flockId: number): Promise<Row> {
  const [flock] = await q`select id, name, breed from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const { eggPrice, birdPrice } = await getFlockPrices(q);
  const [eg] = await q`select coalesce(sum(eggs), 0)::text as egg_count, coalesce(sum(least(eggs, eggs_cracked)), 0)::text as cracked,
      count(case when eggs > 0 and eggs <> eggs_large + eggs_medium + eggs_small + eggs_cracked then 1 end) as ungraded
    from farm.flock_requests where flock_id = ${flockId} and status = 'APPROVED'`;
  const [sold] = await q`select coalesce(-sum(delta), 0)::int as n from farm.flock_movements where flock_id = ${flockId} and reason = 'SOLD'`;
  const [fc] = await q`select coalesce(sum(cost), 0)::text as c from farm.feed_entries where flock_id = ${flockId}`;
  const [hc] = await q`select coalesce(sum(cost), 0)::text as c from farm.health_events where flock_id = ${flockId}`;
  const eggCents = parseCents(eg.egg_count) ?? 0;
  const crackedCents = parseCents(eg.cracked) ?? 0;
  const sellableCents = Math.max(0, eggCents - crackedCents);
  const birdsSold = Number(sold.n);
  // Calculate from the precise egg count, then round to pesewas once, not from rounded crates.
  const denominator = BigInt(EGGS_PER_CRATE * 100);
  const eggRevenue = Number((BigInt(sellableCents) * BigInt(eggPrice) + denominator / 2n) / denominator);
  const birdRevenue = birdsSold * birdPrice;
  const revenue = eggRevenue + birdRevenue;
  const feedCost = parseCents(fc.c) ?? 0;
  const healthCost = parseCents(hc.c) ?? 0;
  const costs = feedCost + healthCost;
  return {
    flock: { id: flock.id, name: flock.name, breed: flock.breed },
    egg_price: fmt(eggPrice), bird_price: fmt(birdPrice),
    eggs_count: fmt(eggCents), cracked_eggs: fmt(crackedCents), sellable_eggs: fmt(sellableCents),
    eggs_per_crate: EGGS_PER_CRATE, eggs_crates: twoDp(sellableCents / 100 / EGGS_PER_CRATE),
    ungraded_records: Number(eg.ungraded), birds_sold: birdsSold,
    egg_revenue: fmt(eggRevenue), bird_revenue: fmt(birdRevenue), revenue: fmt(revenue),
    feed_cost: fmt(feedCost), health_cost: fmt(healthCost), costs: fmt(costs),
    profit: fmt(revenue - costs),
  } as unknown as Row;
}

function flockRequestJson(r: Row): Row {
  const opening = Number(r.opening_birds), before = Number(r.available_before_record);
  const closing = before + Number(r.added) - Number(r.deaths) - Number(r.culled) - Number(r.sold);
  const mortalityBase = before + Number(r.added);
  const eggs = (parseCents(r.eggs) ?? 0) / 100;
  return {
    opening_birds: opening, available_before_record: before, closing_birds: closing,
    mortality_rate: mortalityBase > 0 ? Math.round(Number(r.deaths) / mortalityBase * 1000) / 10 : null,
    production_rate: closing > 0 ? Math.round(eggs / closing * 1000) / 10 : null,
    id: r.id, flock_id: r.flock_id, flock: r.flock, record_date: isoDay(r.record_date),
    deaths: r.deaths, culled: r.culled, sold: r.sold, added: r.added, eggs: fmt(parseCents(r.eggs) ?? 0),
    eggs_large: fmt(parseCents(r.eggs_large) ?? 0), eggs_medium: fmt(parseCents(r.eggs_medium) ?? 0),
    eggs_small: fmt(parseCents(r.eggs_small) ?? 0), eggs_cracked: fmt(parseCents(r.eggs_cracked) ?? 0),
    cause: r.cause, note: r.note, status: r.status, submitted_by: r.submitter,
    submitted_at: new Date(r.submitted_at).toISOString(), decided_by: r.decider ?? null,
    decided_at: r.decided_at ? new Date(r.decided_at).toISOString() : null, decision_note: r.decision_note,
  };
}

export async function listFlockRequests(q: Sql, user: { id: number; role: string }): Promise<Row[]> {
  const all = user.role === "CEO";
  const rows = await q`
    select r.*, f.name as flock, s.username as submitter, d.username as decider,
      coalesce((select sum(m.delta) from farm.flock_movements m where m.flock_id = r.flock_id and m.effective_date < r.record_date), 0) as opening_birds,
      coalesce((select sum(m.delta) from farm.flock_movements m where m.flock_id = r.flock_id and m.effective_date <= r.record_date
        and (m.request_id is null or m.request_id <> r.id)), 0) as available_before_record
    from farm.flock_requests r join farm.flocks f on f.id = r.flock_id
    join farm.employees s on s.id = r.submitted_by left join farm.employees d on d.id = r.decided_by
    where f.removed_at is null and (${all} or r.submitted_by = ${user.id}) and (r.status = 'PENDING' or r.decided_at > now() - interval '30 days')
    order by (r.status = 'PENDING') desc, r.submitted_at desc limit 200`;
  return rows.map(flockRequestJson);
}

/** The manager's daily flock sheet. One request per flock that has something to report. The CEO's own entry is approved at once. */
export async function submitFlockRecord(q: Sql, user: { id: number; role: string }, b: Row, ctx: Ctx): Promise<number> {
  if (!Array.isArray(b.lines)) throw new BadRequest("Send the lines of the flock record.");
  const date = entryDate(b.date);
  const note = String(b.note ?? "").trim().slice(0, 300);
  const lines: { flockId: number; deaths: number; culled: number; sold: number; added: number; eggs: number; gl: number; gm: number; gs: number; gc: number; cause: string }[] = [];
  for (const raw of b.lines as Row[]) {
    const flockId = Number(raw?.flock_id);
    const deaths = count(raw?.deaths, "Deaths");
    const culled = count(raw?.culled, "Culled");
    const sold = count(raw?.sold, "Birds sold");
    const added = count(raw?.added, "Birds added");
    const gl = eggGrade(raw?.eggs_large), gm = eggGrade(raw?.eggs_medium), gs = eggGrade(raw?.eggs_small), gc = eggGrade(raw?.eggs_cracked);
    const graded = GRADE_KEYS.some(k => raw?.[k] != null && String(raw[k]).trim() !== "");
    const totalEntered = raw?.eggs != null && String(raw.eggs).trim() !== "";
    const eggs = graded ? gl + gm + gs + gc : eggGrade(raw?.eggs);
    if (graded && totalEntered && eggGrade(raw.eggs) !== eggs) throw new BadRequest("The egg total must match the sum of the grades.");
    if (eggs > MAX_EGG_CENTS) throw new BadRequest("Egg count is too large.");
    if (deaths + culled + sold + added === 0 && !graded && !totalEntered) continue;
    lines.push({ flockId, deaths, culled, sold, added, eggs, gl, gm, gs, gc, cause: String(raw?.cause ?? "").trim().slice(0, 80) });
  }
  if (lines.length === 0) throw new BadRequest("Enter at least one number.");
  const ids: number[] = [];
  await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    // Lock flocks in a consistent order; a CEO's entire save is one transaction.
    for (const l of lines.sort((a, b) => a.flockId - b.flockId)) {
      const [f] = Number.isInteger(l.flockId) ? await t`select id, is_active, placed_date from farm.flocks where id = ${l.flockId} and removed_at is null for update` : [];
      if (!f || !f.is_active) throw new BadRequest("Choose a flock from the list.");
      if (date < isoDay(f.placed_date)) throw new BadRequest("That date is before the flock was placed.");
      let id: number;
      try {
        [{ id }] = await t`insert into farm.flock_requests
          (flock_id, record_date, deaths, culled, sold, added, eggs, eggs_large, eggs_medium, eggs_small, eggs_cracked, cause, note, submitted_by)
          values (${l.flockId}, ${date}, ${l.deaths}, ${l.culled}, ${l.sold}, ${l.added}, ${fmt(l.eggs)},
                  ${fmt(l.gl)}, ${fmt(l.gm)}, ${fmt(l.gs)}, ${fmt(l.gc)}, ${l.cause}, ${note}, ${user.id})
          returning id`;
      } catch (e) {
        if (isUniqueViolation(e)) throw new RuleError("That flock already has a record for this date. Ask the CEO to reject it first if it must be changed.");
        throw e;
      }
      ids.push(id);
      await audit(t, user.id, "flock.requested", { targetType: "FlockRequest", targetId: id, detail: { flock: l.flockId, date }, ctx });
    }
    if (user.role === "CEO") for (const id of ids) await applyFlockRequest(t, user, id, {}, ctx);
  });
  return ids.length;
}

export async function approveFlockRequest(q: Sql, ceo: { id: number }, id: number, b: Row, ctx: Ctx): Promise<{ added: Row[]; missing: string[] }> {
  return await q.begin(async (tx) => applyFlockRequest(tx as unknown as Sql, ceo, id, b, ctx)) as { added: Row[]; missing: string[] };
}

async function applyFlockRequest(t: Sql, ceo: { id: number }, id: number, b: Row, ctx: Ctx): Promise<{ added: Row[]; missing: string[] }> {
    const [r] = await t`select * from farm.flock_requests where id = ${id} for update`;
    if (!r) throw new NotFound();
    if (r.status !== "PENDING") throw new RuleError("That record has already been decided.");
    const [flock] = await t`select id, name from farm.flocks where id = ${r.flock_id} and removed_at is null for update`;
    if (!flock) throw new NotFound();
    const pick = (k: string, what: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? r[k] : count(b[k], what));
    const deaths = pick("deaths", "Deaths"), culled = pick("culled", "Culled"), sold = pick("sold", "Birds sold"), added = pick("added", "Birds added");
    let gl = parseCents(r.eggs_large) ?? 0, gm = parseCents(r.eggs_medium) ?? 0, gs = parseCents(r.eggs_small) ?? 0, gc = parseCents(r.eggs_cracked) ?? 0;
    const hadGrades = gl + gm + gs + gc > 0;
    let gradesTouched = false;
    for (const [k, setter] of [["eggs_large", (x: number) => (gl = x)], ["eggs_medium", (x: number) => (gm = x)], ["eggs_small", (x: number) => (gs = x)], ["eggs_cracked", (x: number) => (gc = x)]] as [string, (x: number) => void][]) {
      if (b[k] !== undefined && b[k] !== null && b[k] !== "") { setter(eggGrade(b[k])); gradesTouched = true; }
    }
    let eggs = parseCents(r.eggs) ?? 0;
    if (gradesTouched) eggs = gl + gm + gs + gc;
    if (b.eggs !== undefined && b.eggs !== null && b.eggs !== "") {
      const e = eggGrade(b.eggs);
      if ((hadGrades || gradesTouched) && e !== gl + gm + gs + gc) throw new BadRequest("Correct individual grades rather than changing the total alone.");
      eggs = e;
    }
    if (eggs > MAX_EGG_CENTS) throw new BadRequest("Egg count is too large.");
    const net = added - deaths - culled - sold;
    if ((await birdsOnHand(t, r.flock_id)) + net < 0) throw new RuleError("That would leave fewer than zero birds. Check the numbers.");
    const moves: [number, string][] = [[added, "ADDED"], [-deaths, "DEATH"], [-culled, "CULL"], [-sold, "SOLD"]];
    for (const [delta, reason] of moves) {
      if (delta === 0) continue;
      await t`insert into farm.flock_movements (flock_id, delta, reason, effective_date, request_id, actor_id, cause)
        values (${r.flock_id}, ${delta}, ${reason}, ${r.record_date}, ${id}, ${ceo.id}, ${reason === "DEATH" ? r.cause : ""})`;
    }
    await t`update farm.flock_requests set status = 'APPROVED', decided_by = ${ceo.id}, decided_at = now(),
      deaths = ${deaths}, culled = ${culled}, sold = ${sold}, added = ${added}, eggs = ${fmt(eggs)},
      eggs_large = ${fmt(gl)}, eggs_medium = ${fmt(gm)}, eggs_small = ${fmt(gs)}, eggs_cracked = ${fmt(gc)} where id = ${id}`;
    await audit(t, ceo.id, "flock.approved", {
      targetType: "FlockRequest", targetId: id,
      detail: { asked: { deaths: r.deaths, culled: r.culled, sold: r.sold, added: r.added, eggs: r.eggs }, approved: { deaths, culled, sold, added, eggs: fmt(eggs), large: fmt(gl), medium: fmt(gm), small: fmt(gs), cracked: fmt(gc) } }, ctx,
    });
    // The approved eggs go into stock in the same step, so the daily record is the only place eggs are typed.
    return await eggsIntoStock(t, { ...r, flock_name: flock.name }, { gl, gm, gs }, ceo.id, ctx);
}

export async function rejectFlockRequest(q: Sql, ceo: { id: number }, id: number, note: string, ctx: Ctx, ownOnly = false): Promise<void> {
  const why = note.trim().slice(0, 300);
  if (!why) throw new BadRequest("Give a short reason so the manager knows what to fix.");
  const [r] = await q`update farm.flock_requests set status = 'REJECTED', decided_by = ${ceo.id}, decided_at = now(), decision_note = ${why}
    where id = ${id} and status = 'PENDING' and (${!ownOnly} or submitted_by = ${ceo.id}) returning id`;
  if (!r) throw new RuleError("That record has already been decided or does not exist.");
  await audit(q, ceo.id, ownOnly ? "flock.withdrawn" : "flock.rejected", { targetType: "FlockRequest", targetId: id, ctx });
}
