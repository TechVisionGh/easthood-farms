import { BadRequest, RuleError } from "./errors.ts";
import { audit, type Ctx } from "./audit.ts";
import type { Sql, Row } from "./db.ts";
const KEY = "workplace_geofence";

function number(value: unknown, min: number, max: number) {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function parseWorkplace(input: Row) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const latitude = number(input.latitude, -90, 90);
  const longitude = number(input.longitude, -180, 180);
  const radius_m = number(input.radius_m, 25, 2000);
  if (!name || name.length > 80 || latitude === null || longitude === null || radius_m === null || !Number.isInteger(radius_m))
    throw new BadRequest("Enter a workplace name, valid latitude and longitude, and a radius from 25 to 2000 metres.");
  return { name, latitude, longitude, radius_m };
}

export function distanceMetres(a: number, b: number, c: number, d: number) {
  const rad = Math.PI / 180;
  const x = Math.sin((c-a)*rad/2)**2 + Math.cos(a*rad)*Math.cos(c*rad)*Math.sin((d-b)*rad/2)**2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, x))));
}

export function verifyClockIn(site: ReturnType<typeof parseWorkplace> | null, lat: number | null, lng: number | null, evidence: Row) {
  const accuracy = typeof evidence.accuracy === "number" ? number(evidence.accuracy, 0.01, 100000) : null;
  if (evidence.mock === true) throw new RuleError("Simulated locations cannot be used to clock in.");
  // Strict: with no workplace saved there is no place anyone may clock in from.
  if (!site) throw new RuleError("Clock-in is closed until the CEO sets the workplace location. Ask the CEO to open Workplace clock-in and use their current location at the farm.");
  if (lat === null || lng === null) throw new RuleError("A precise workplace location is required to clock in.");
  const age = typeof evidence.recorded_at_ms === "number" ? Date.now() - evidence.recorded_at_ms : NaN;
  if (!Number.isFinite(age) || age > 60000 || age < -10000)
    throw new RuleError("Your location is missing or too old. Enable precise location and try again.");
  if (accuracy === null || accuracy > Math.min(50, site.radius_m / 2))
    throw new RuleError("Your location is not accurate enough. Move outdoors or near a window and try again.");
  const distance = distanceMetres(lat, lng, site.latitude, site.longitude);
  if (distance + accuracy > site.radius_m)
    throw new RuleError("Clock-in refused: your reported location cannot be verified inside the approved workplace.");
  return { accuracy, distance: Math.round(distance) };
}

export async function getWorkplace(q: Sql) {
  const [row] = await q`select value from farm.app_settings where key = ${KEY}`;
  if (!row) return null;
  try { return parseWorkplace(JSON.parse(row.value)); }
  catch { throw new RuleError("Workplace location configuration is invalid. Contact the General Manager."); }
}
export async function saveWorkplace(q: Sql, actorId: number, input: Row, ctx: Ctx) {
  const site = parseWorkplace(input);
  await q.begin(async (tx) => {
    const t = tx as unknown as Sql;
    await t`insert into farm.app_settings (key, value, is_secret, updated_by, updated_at)
      values (${KEY}, ${JSON.stringify(site)}, false, ${actorId}, now())
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`;
    await audit(t, actorId, "settings.workplace_updated", { targetType: "AppSettings", detail: site, ctx });
  });
  return site;
}
