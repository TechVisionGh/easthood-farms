// Farm records, owner-defined performance benchmarks and a transparent completed-day forecast.
import type { Row, Sql } from "./db.ts";
import { audit, type Ctx } from "./audit.ts";
import { BadRequest, NotFound, RuleError } from "./errors.ts";
import { parseCents } from "./money.ts";
import { summarizeWeek } from "./insight-metrics.ts";
import { getFlockPrices } from "./settings.ts";

const kinds = ["CLEANING", "DISINFECTION", "VISITOR", "PEST_CONTROL", "INSPECTION", "BATCH_SOURCE", "BATCH_DISPATCH"];
const iso = (v: unknown) => v instanceof Date ? v.toISOString().slice(0,10) : String(v);
const offset = (date: string, days: number) => iso(new Date(new Date(date + "T00:00:00Z").getTime() + days * 86400000));
const nowDay = () => iso(new Date());
const cents = (v: unknown) => parseCents(v) ?? 0;

function validDate(value: unknown, today = nowDay()) {
  const date = String(value ?? "").trim() || today;
  const parsed = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || iso(parsed) !== date || date > today)
    throw new BadRequest("Enter a valid record date, not in the future.");
  return date;
}
function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new BadRequest(label + " is required (up to " + max + " characters).");
  return value.trim();
}
function target(value: unknown, label: string, min: number, max: number) {
  const s = String(value ?? "").trim();
  if (!s) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(s) || Number(s) < min || Number(s) > max) throw new BadRequest(label + " is outside the permitted range.");
  return Number(s).toFixed(2);
}
async function findFlock(q: Sql, id: number, lock = false) {
  if (!Number.isSafeInteger(id) || id < 1) throw new BadRequest("Invalid flock.");
  const rows = lock ? await q`select id,name,placed_date,is_active from farm.flocks where id = ${id} and removed_at is null for update`
    : await q`select id,name,placed_date,is_active from farm.flocks where id = ${id} and removed_at is null`;
  if (!rows.length) throw new NotFound("That flock was not found.");
  return rows[0];
}
export async function recordOperation(q: Sql, user: {id: number}, id: number, b: Row, ctx: Ctx) {
  const date = validDate(b.record_date);
  const kind = String(b.kind ?? "");
  if (!kinds.includes(kind)) throw new BadRequest("Choose a valid biosecurity or traceability record type.");
  const reference = requiredText(b.reference, "Person, location or lot reference", 150);
  const note = requiredText(b.note, "Activity details", 500);
  if (typeof b.needs_action !== "boolean") throw new BadRequest("Choose whether follow-up is needed.");
  return q.begin(async tx => {
    const t = tx as unknown as Sql;
    const f = await findFlock(t,id,true);
    if (!f.is_active || date < iso(f.placed_date)) throw new BadRequest("Choose an active flock and a date on or after placement.");
    const [row] = await t`insert into farm.flock_operations (flock_id, record_date, kind, reference, note, needs_action, recorded_by)
      values (${id},${date},${kind},${reference},${note},${b.needs_action},${user.id}) returning id`;
    await audit(t,user.id,"flock.operation.recorded",{targetType:"Flock",targetId:id,detail:{entry_id:row.id,kind,date},ctx});
    return Number(row.id);
  });
}
export async function resolveOperation(q: Sql, user: {id: number}, id: number, entryId: number, b: Row, ctx: Ctx) {
  if (!Number.isSafeInteger(entryId) || entryId < 1) throw new BadRequest("Invalid record.");
  const resolution = requiredText(b.resolution,"Resolution",500);
  return q.begin(async tx => {
    const t = tx as unknown as Sql;
    await findFlock(t,id,true);
    const [r] = await t`select id, needs_action, resolved_at from farm.flock_operations where id = ${entryId} and flock_id = ${id} for update`;
    if (!r) throw new NotFound("That record was not found.");
    if (!r.needs_action || r.resolved_at) throw new RuleError("This record does not have an open follow-up.");
    await t`update farm.flock_operations set resolved_by = ${user.id}, resolved_at = now(), resolution = ${resolution} where id = ${entryId}`;
    await audit(t,user.id,"flock.operation.resolved",{targetType:"Flock",targetId:id,detail:{entry_id:entryId},ctx});
  });
}
export async function saveTargets(q: Sql,user: {id: number},id: number,b: Row,ctx: Ctx) {
  const lay = target(b.laying_rate,"Laying target",0,100);
  const feed = target(b.feed_kg_per_crate,"Feed target",0.01,10000);
  return q.begin(async tx => {
    const t = tx as unknown as Sql;
    const f = await findFlock(t,id,true);
    if (!f.is_active) throw new BadRequest("Choose an active flock.");
    const [existing] = await t`select flock_id from farm.flock_targets where flock_id = ${id}`;
    if (existing) await t`update farm.flock_targets set laying_rate=${lay},feed_kg_per_crate=${feed},updated_by=${user.id} where flock_id=${id}`;
    else await t`insert into farm.flock_targets (flock_id,laying_rate,feed_kg_per_crate,updated_by) values (${id},${lay},${feed},${user.id})`;
    await audit(t,user.id,"flock.targets.updated",{targetType:"Flock",targetId:id,detail:{lay,feed},ctx});
  });
}

/** Only the newest record for the same vaccine name schedules the next dose. */
export async function farmHealthAlerts(q: Sql, today = nowDay()) {
  const until = offset(today,7);
  const rows = await q`select h.id,h.flock_id,f.name as flock,h.name,h.next_due
    from farm.health_events h join farm.flocks f on f.id=h.flock_id
    where f.is_active = true and h.kind='VACCINE' and h.next_due <= ${until}
    and not exists (select 1 from farm.health_events n where n.flock_id=h.flock_id and n.kind=h.kind
      and lower(trim(n.name))=lower(trim(h.name)) and (n.record_date>h.record_date or (n.record_date=h.record_date and n.id>h.id)))
    order by h.next_due,h.id`;
  return rows.map(r => ({id:Number(r.id),flock_id:Number(r.flock_id),flock:r.flock,name:r.name,date:iso(r.next_due),
    status:iso(r.next_due)<today?"OVERDUE":iso(r.next_due)===today?"DUE_TODAY":"UPCOMING"}));
}
export async function farmOperationsAlerts(q: Sql) {
  const rows = await q`select o.flock_id,f.name as flock,count(*) as open_count from farm.flock_operations o
    join farm.flocks f on f.id=o.flock_id where f.removed_at is null and o.needs_action=true and o.resolved_at is null
    group by o.flock_id,f.name order by f.name`;
  return rows.map(r => ({flock_id:Number(r.flock_id),flock:r.flock,open_count:Number(r.open_count)}));
}

export async function flockInsights(q: Sql,id: number) {
  const f = await findFlock(q,id);
  const today = nowDay(), end = offset(today,-1), start = offset(today,-14);
  const [opening] = await q`select coalesce(sum(delta),0) as n from farm.flock_movements where flock_id=${id} and effective_date<${start}`;
  const movements = await q`select effective_date as day, sum(delta) as delta,
    sum(case when reason='DEATH' then -delta else 0 end) as deaths, sum(case when reason='SOLD' then -delta else 0 end) as sold
    from farm.flock_movements where flock_id=${id} and effective_date between ${start} and ${end} group by effective_date`;
  const eggs = await q`select record_date as day,sum(eggs) as eggs,sum(least(eggs,eggs_cracked)) as cracked
    from farm.flock_requests where flock_id=${id} and status='APPROVED' and record_date between ${start} and ${end} group by record_date`;
  const feed = await q`select record_date as day,sum(kg) as kg,sum(cost) as cost from farm.feed_entries
    where flock_id=${id} and record_date between ${start} and ${end} group by record_date`;
  const health = await q`select record_date as day,sum(cost) as cost from farm.health_events
    where flock_id=${id} and record_date between ${start} and ${end} group by record_date`;
  const map = (rows: Row[])=>new Map(rows.map(r=>[iso(r.day),r]));
  const m=map(movements), e=map(eggs), a=map(feed), h=map(health);
  const prices=await getFlockPrices(q);
  let birds=Number(opening.n);
  const days: Row[]=[];
  for(let i=0;i<14;i++){
    const day=offset(start,i), move=m.get(day), egg=e.get(day), food=a.get(day), med=h.get(day);
    birds+=Number(move?.delta??0);
    if(day<iso(f.placed_date)) continue;
    days.push({date:day,closing:birds,deaths:Number(move?.deaths??0),sold:Number(move?.sold??0),eggs:egg?Number(egg.eggs):null,
      sellable:egg?Math.max(0,Number(egg.eggs)-Number(egg.cracked)):null,feed_kg:food?Number(food.kg):null,
      cost_cents:cents(food?.cost)+cents(med?.cost)});
  }
  const [targets] = await q`select laying_rate,feed_kg_per_crate from farm.flock_targets where flock_id=${id}`;
  const logs = await q`select o.*,e.full_name as recorder,r.full_name as resolver from farm.flock_operations o
    join farm.employees e on e.id=o.recorded_by left join farm.employees r on r.id=o.resolved_by
    where o.flock_id=${id} order by case when o.needs_action=true and o.resolved_at is null then 0 else 1 end, o.record_date desc,o.id desc limit 100`;
  const latest=summarizeWeek(days.filter(d=>d.date>=offset(today,-7)),prices.eggPrice,prices.birdPrice);
  const previous=summarizeWeek(days.filter(d=>d.date<offset(today,-7)),prices.eggPrice,prices.birdPrice);
  // A closed flock or a flock whose population changed is not a stable forecasting basis.
  const [live] = await q`select coalesce(sum(delta),0) as n from farm.flock_movements where flock_id=${id}`;
  if(!f.is_active || Number(live.n)!==days.at(-1)?.closing || days.slice(-7).some(d=>d.closing!==days.at(-1)?.closing)) latest.forecast_eggs=null;
  return {flock:{id:Number(f.id),name:f.name,active:!!f.is_active,placed_date:iso(f.placed_date)},end,
    current:latest,previous,days:days.reverse(),targets:{laying_rate:targets?.laying_rate==null?null:Number(targets.laying_rate),
      feed_kg_per_crate:targets?.feed_kg_per_crate==null?null:Number(targets.feed_kg_per_crate)},
    health_alerts:(await farmHealthAlerts(q,today)).filter(r=>r.flock_id===id),
    operations:logs.map(r=>({id:Number(r.id),record_date:iso(r.record_date),kind:r.kind,reference:r.reference,note:r.note,
      recorder:r.recorder,open:!!r.needs_action&&!r.resolved_at,resolution:r.resolution??"",resolver:r.resolver??""}))};
}
