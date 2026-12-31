// Daily water consumption and measured house conditions. No universal health thresholds are assumed.
import type { Row, Sql } from "./db.ts";
import { audit, type Ctx } from "./audit.ts";
import { BadRequest, NotFound, RuleError, isUniqueViolation } from "./errors.ts";

function measurement(value: unknown, label: string, min: number, max: number, required = false) {
  const s = String(value ?? "").trim();
  if (!s && !required) return null;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(s) || Number(s) < min || Number(s) > max) {
    throw new BadRequest(label + " must be between " + min + " and " + max + ", with at most two decimal places.");
  }
  return Number(s).toFixed(2);
}
const isoDay = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
export function environmentInput(b: Row) {
  const date = String(b.record_date ?? "").trim() || new Date().toISOString().slice(0, 10);
  const parsed = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || isoDay(parsed) !== date || date > isoDay(new Date())) {
    throw new BadRequest("Enter a valid record date, not in the future.");
  }
  return {
    date,
    water: measurement(b.water_l, "Water (litres)", 0, 10000000, true),
    temperature: measurement(b.temperature_c, "Temperature (°C)", -20, 70),
    humidity: measurement(b.humidity_pct, "Humidity (%)", 0, 100),
    note: String(b.note ?? "").trim().slice(0, 300),
  };
}
export async function recordEnvironment(q: Sql, user: {id: number}, flockId: number, b: Row, ctx: Ctx) {
  const v = environmentInput(b);
  try {
    return await q.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const [flock] = await t`select id, is_active, placed_date from farm.flocks where id = ${flockId} and removed_at is null for update`;
      if (!flock) throw new NotFound("That flock was not found.");
      if (!flock.is_active || v.date < isoDay(flock.placed_date)) throw new BadRequest("Choose an active flock and a date on or after placement.");
      const [row] = await t`insert into farm.environment_entries (flock_id, record_date, water_l, temperature_c, humidity_pct, note, recorded_by)
        values (${flockId}, ${v.date}, ${v.water}, ${v.temperature}, ${v.humidity}, ${v.note}, ${user.id}) returning id`;
      await audit(t, user.id, "environment.recorded", { targetType: "Flock", targetId: flockId, detail: { date: v.date, entry_id: row.id }, ctx });
      return row.id as number;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("Water and house conditions have already been recorded for this flock and date.");
    throw e;
  }
}
export async function flockEnvironment(q: Sql, flockId: number) {
  const [flock] = await q`select id, name from farm.flocks where id = ${flockId} and removed_at is null`;
  if (!flock) throw new NotFound("That flock was not found.");
  const rows = await q`select e.id, e.record_date, e.water_l, e.temperature_c, e.humidity_pct, e.note,
    (select coalesce(sum(m.delta),0) from farm.flock_movements m where m.flock_id = e.flock_id and m.effective_date <= e.record_date) as birds
    from farm.environment_entries e where e.flock_id = ${flockId} order by e.record_date desc limit 30`;
  const display = (v: unknown) => v == null ? "" : Number(v).toFixed(2);
  return { flock, entries: rows.map(r => ({
    id: Number(r.id), record_date: isoDay(r.record_date), water_l: display(r.water_l),
    temperature_c: display(r.temperature_c), humidity_pct: display(r.humidity_pct),
    ml_per_bird: Number(r.birds) > 0 ? String(Math.round(Number(r.water_l) * 1000 / Number(r.birds))) : "",
    note: r.note,
  })) };
}
