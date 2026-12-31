// KYC, location consent, clock in/out and location pings.
import { audit, type Ctx } from "./audit.ts";
import { getWorkplace, verifyClockIn } from "./workplace.ts";
import { cfg } from "./config.ts";
import { decryptText, encryptText } from "./crypto.ts";
import type { Row, Sql } from "./db.ts";
import { isUniqueViolation, RuleError } from "./errors.ts";
import type { Storage } from "./storage.ts";

export type Role = "CEO" | "MANAGER" | "CASHIER";

export interface Employee {
  id: number;
  username: string;
  role: Role;
  full_name: string;
  branch: string;
  reports_to: number | null;
  is_active: boolean;
}

export const CONSENT_TEXT_VERSION = "2026-10-v1";
export const KYC_ID_TYPES = ["Ghana Card", "Voter ID", "Passport", "Driver's licence"];

export const displayName = (e: Row): string => e.full_name || e.username;

/** CEO supervises every manager and cashier; a manager supervises only the cashiers assigned to them. */
export function canSupervise(supervisor: Employee, other: Employee): boolean {
  if (other.id === supervisor.id) return false;
  if (supervisor.role === "CEO") return other.role === "MANAGER" || other.role === "CASHIER";
  if (supervisor.role === "MANAGER") return other.role === "CASHIER" && other.reports_to === supervisor.id;
  return false;
}

// ---------------------------------------------------------------- KYC

export interface KycInput {
  legal_name: string;
  date_of_birth: string; // YYYY-MM-DD
  residential_address: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  id_type: string;
  id_number: string;
}

export interface UploadedImage {
  bytes: Uint8Array;
  contentType: "image/jpeg" | "image/png";
}

const ext = (t: UploadedImage["contentType"]) => (t === "image/png" ? "png" : "jpg");

export async function submitKyc(
  sql: Sql,
  store: Storage,
  employee: Employee,
  data: KycInput,
  idFront: UploadedImage,
  selfie: UploadedImage,
  ctx: Ctx,
  evidence: Row = {},
): Promise<void> {
  if (employee.role !== "CASHIER") throw new RuleError("KYC is completed by cashiers.");
  const idNumber = data.id_number.trim().toUpperCase().replace(/\s+/g, "");
  if (idNumber.length < 6) throw new RuleError("Enter the full ID number exactly as printed on the card.");

  const assertEditable = (status: string | undefined) => {
    if (status === "PENDING") throw new RuleError("Your KYC is already waiting for review.");
    if (status === "APPROVED") {
      throw new RuleError("Your KYC is already approved. Ask your manager to reopen it to change it.");
    }
  };
  const [existing] = await sql`select status from farm.kyc_profiles where employee_id = ${employee.id}`;
  assertEditable(existing?.status);

  const encrypted = await encryptText(idNumber);
  const base = `${employee.id}/${crypto.randomUUID()}`;
  const idPath = `${base}-id.${ext(idFront.contentType)}`;
  const selfiePath = `${base}-selfie.${ext(selfie.contentType)}`;
  await store.put(idPath, idFront.bytes, idFront.contentType);
  try {
    await store.put(selfiePath, selfie.bytes, selfie.contentType);
  } catch (e) {
    await store.remove([idPath]).catch(() => {});
    throw e;
  }

  let oldPaths: string[] = [];
  try {
    oldPaths = await sql.begin(async (tx) => {
      await tx`insert into farm.kyc_profiles (employee_id) values (${employee.id})
               on conflict (employee_id) do nothing`;
      const [kyc] = await tx`select * from farm.kyc_profiles where employee_id = ${employee.id} for update`;
      assertEditable(kyc.status);
      await tx`
        update farm.kyc_profiles set
          status = 'PENDING', legal_name = ${data.legal_name.trim()},
          date_of_birth = ${data.date_of_birth}::date,
          residential_address = ${data.residential_address.trim()},
          emergency_contact_name = ${data.emergency_contact_name.trim()},
          emergency_contact_phone = ${data.emergency_contact_phone.trim()},
          id_type = ${data.id_type}, id_number_encrypted = ${encrypted},
          id_number_last4 = ${idNumber.slice(-4)},
          id_front_path = ${idPath}, selfie_path = ${selfiePath},
          submitted_at = now(), reviewed_by = null, reviewed_at = null, review_note = ''
        where id = ${kyc.id}`;
      await audit(tx as unknown as Sql, employee.id, "kyc.submitted", {
        targetType: "KycProfile", targetId: kyc.id, ctx,
      });
      return [kyc.id_front_path, kyc.selfie_path].filter(Boolean) as string[];
    }) as unknown as string[];
  } catch (e) {
    await store.remove([idPath, selfiePath]).catch(() => {});
    throw e;
  }
  // The earlier (rejected) photos are no longer needed.
  await store.remove(oldPaths).catch(() => {});
}

export async function reviewKyc(
  sql: Sql,
  reviewer: Employee,
  employeeId: number,
  approve: boolean,
  note: string,
  ctx: Ctx,
): Promise<string> {
  return await sql.begin(async (tx) => {
    const [target] = await tx`select id, username, role, full_name, branch, reports_to, is_active
                              from farm.employees where id = ${employeeId}`;
    const [kyc] = await tx`select * from farm.kyc_profiles where employee_id = ${employeeId} for update`;
    if (!target || !kyc) throw new RuleError("Not found.", 404);
    if (!canSupervise(reviewer, target as unknown as Employee)) {
      throw new RuleError("You are not allowed to review this employee.");
    }
    if (kyc.status !== "PENDING") throw new RuleError("Only submissions waiting for review can be decided.");
    if (!approve && !note.trim()) throw new RuleError("Give a short reason so the cashier knows what to fix.");
    const status = approve ? "APPROVED" : "REJECTED";
    await tx`update farm.kyc_profiles set status = ${status}, reviewed_by = ${reviewer.id},
             reviewed_at = now(), review_note = ${note.trim().slice(0, 300)} where id = ${kyc.id}`;
    await audit(tx as unknown as Sql, reviewer.id, approve ? "kyc.approved" : "kyc.rejected", {
      targetType: "KycProfile", targetId: kyc.id, detail: { employee: target.username }, ctx,
    });
    return status;
  }) as unknown as string;
}

export async function revealIdNumber(sql: Sql, reviewer: Employee, kyc: Row, ctx: Ctx): Promise<string> {
  const value = await decryptText(kyc.id_number_encrypted);
  await audit(sql, reviewer.id, "kyc.id_number_revealed", {
    targetType: "KycProfile", targetId: kyc.id, ctx,
  });
  return value;
}

// ---------------------------------------------------------------- consent

export async function setLocationConsent(sql: Sql, employee: Employee, granted: boolean, ctx: Ctx): Promise<void> {
  await sql.begin(async (tx) => {
    const [row] = granted
      ? await tx`insert into farm.location_consents (employee_id, granted, granted_at, revoked_at, text_version)
                 values (${employee.id}, true, now(), null, ${CONSENT_TEXT_VERSION})
                 on conflict (employee_id) do update set granted = true, granted_at = now(),
                   revoked_at = null, text_version = ${CONSENT_TEXT_VERSION}
                 returning id`
      : await tx`insert into farm.location_consents (employee_id, granted, revoked_at, text_version)
                 values (${employee.id}, false, now(), ${CONSENT_TEXT_VERSION})
                 on conflict (employee_id) do update set granted = false, revoked_at = now(),
                   text_version = ${CONSENT_TEXT_VERSION}
                 returning id`;
    await audit(tx as unknown as Sql, employee.id,
      granted ? "location.consent_granted" : "location.consent_revoked",
      { targetType: "LocationConsent", targetId: row.id, ctx });
  });
}

export async function hasConsent(q: Sql, employeeId: number): Promise<boolean> {
  const [row] = await q`select 1 as ok from farm.location_consents where employee_id = ${employeeId} and granted`;
  return !!row;
}

export async function openSession(q: Sql, employeeId: number): Promise<Row | undefined> {
  const [row] = await q`select * from farm.work_sessions where employee_id = ${employeeId} and clock_out_at is null`;
  return row;
}

// ---------------------------------------------------------------- clock in/out and pings

/** null for missing, throws for junk or out of range. Six decimal places, like the column. */
export function coord(value: unknown, low: number, high: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") {
    throw new RuleError("Location values were not valid numbers.");
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new RuleError("Location values were not valid numbers.");
  if (n < low || n > high) throw new RuleError("Location values are out of range.");
  return Number(n.toFixed(6));
}

export async function clockIn(
  sql: Sql,
  employee: Employee,
  latitude: unknown,
  longitude: unknown,
  ctx: Ctx,
  evidence: Row = {},
): Promise<void> {
  if (employee.role !== "CASHIER" && employee.role !== "MANAGER") throw new RuleError("Only cashiers and managers clock in.");
  const c = cfg();
  if (employee.role === "CASHIER" && c.requireKycApprovedForPos) {
    const [kyc] = await sql`select status from farm.kyc_profiles where employee_id = ${employee.id}`;
    if (!kyc || kyc.status !== "APPROVED") {
      throw new RuleError("Your KYC must be approved before you can start work.");
    }
  }
  const lat = coord(latitude, -90, 90);
  const lng = coord(longitude, -180, 180);
  const site = await getWorkplace(sql);
  if (c.requireLocationForShift || site) {
    if (!(await hasConsent(sql, employee.id))) throw new RuleError("Allow location sharing before clocking in.");
    if (lat === null || lng === null) {
      throw new RuleError("Your device location is needed to clock in. Allow it on this device and try again.");
    }
  }
  const verification = verifyClockIn(site, lat, lng, evidence);
  try {
    await sql.begin(async (tx) => {
      const [session] = await tx`
        insert into farm.work_sessions (employee_id, clock_in_latitude, clock_in_longitude)
        values (${employee.id}, ${lat}, ${lng}) returning id`;
      if (lat !== null && lng !== null) {
        await tx`insert into farm.location_pings (employee_id, work_session_id, kind, latitude, longitude, accuracy_m, recorded_at, ip_address)
                 values (${employee.id}, ${session.id}, 'POSITION', ${lat}, ${lng}, ${verification.accuracy}, now(), ${ctx.ip})`;
      }
      await audit(tx as unknown as Sql, employee.id, "work.clock_in", {
        targetType: "WorkSession", targetId: session.id, detail: { workplace: site?.name ?? null, distance_m: verification.distance, accuracy_m: verification.accuracy }, ctx,
      });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("You are already clocked in.");
    throw e;
  }
}

export async function clockOut(
  sql: Sql,
  employee: Employee,
  latitude: unknown,
  longitude: unknown,
  ctx: Ctx,
): Promise<void> {
  const lat = coord(latitude, -90, 90);
  const lng = coord(longitude, -180, 180);
  await sql.begin(async (tx) => {
    const [session] = await tx`select * from farm.work_sessions
                               where employee_id = ${employee.id} and clock_out_at is null for update`;
    if (!session) throw new RuleError("You are not clocked in.");
    // A shift with unfinished sales must not be left dangling.
    const [open] = await tx`
      select 1 as x from farm.sales where work_session_id = ${session.id} and status = 'OPEN'
      union all
      select 1 from farm.payments p join farm.sales s on s.id = p.sale_id
        where s.work_session_id = ${session.id} and p.status = 'PENDING'
      limit 1`;
    if (open) throw new RuleError("Finish or cancel your open sales before clocking out.");
    await tx`update farm.work_sessions set clock_out_at = now(), clock_out_latitude = ${lat},
             clock_out_longitude = ${lng} where id = ${session.id}`;
    await audit(tx as unknown as Sql, employee.id, "work.clock_out", {
      targetType: "WorkSession", targetId: session.id, ctx,
    });
  });
}

const PING_KINDS = ["POSITION", "PERMISSION_GRANTED", "PERMISSION_DENIED", "POSITION_UNAVAILABLE"];

/** Optional device timestamp (epoch ms) so points buffered offline keep their real time. */
function deviceTime(payload: Row, now: Date): Date {
  const raw = payload.recorded_at_ms;
  if (raw === undefined || raw === null || raw === "") return now;
  const ms = Number(raw);
  if (!Number.isFinite(ms)) throw new RuleError("Location time was not valid.");
  const when = new Date(ms);
  if (Number.isNaN(when.getTime())) throw new RuleError("Location time was not valid.");
  if (when.getTime() > now.getTime() + 5 * 60_000) throw new RuleError("Location time is in the future.");
  if (when.getTime() < now.getTime() - cfg().locationMaxAgeHours * 3_600_000) {
    throw new RuleError("Location point is too old.");
  }
  return when;
}

function buildPing(payload: Row, now: Date) {
  const kind = payload.kind || "POSITION";
  if (!PING_KINDS.includes(kind)) throw new RuleError("Unknown location event.");
  let lat: number | null = null;
  let lng: number | null = null;
  let accuracy: number | null = null;
  if (kind === "POSITION") {
    lat = coord(payload.latitude, -90, 90);
    lng = coord(payload.longitude, -180, 180);
    if (lat === null || lng === null) throw new RuleError("Position needs latitude and longitude.");
    if (payload.accuracy !== undefined && payload.accuracy !== null && payload.accuracy !== "") {
      accuracy = Number(payload.accuracy);
      if (!Number.isFinite(accuracy)) throw new RuleError("Accuracy must be a number.");
    }
  }
  return { kind, lat, lng, accuracy, recordedAt: deviceTime(payload, now) };
}

/** Stores a batch of location events. Only accepted for employees who consented and are clocked in. */
export async function recordPings(
  sql: Sql,
  employee: Employee,
  points: unknown[],
  ctx: Ctx,
): Promise<{ accepted: number; rejected: number }> {
  const consent = await hasConsent(sql, employee.id);
  const session = consent ? await openSession(sql, employee.id) : undefined;
  if (!consent || !session) return { accepted: 0, rejected: points.length };
  const now = new Date();
  const rows = [];
  let rejected = 0;
  for (const p of points) {
    try {
      const built = buildPing(p && typeof p === "object" && !Array.isArray(p) ? (p as Row) : {}, now);
      rows.push({
        employee_id: employee.id, work_session_id: session.id, kind: built.kind,
        latitude: built.lat, longitude: built.lng, accuracy_m: built.accuracy,
        recorded_at: built.recordedAt, ip_address: ctx.ip,
      });
    } catch (e) {
      if (e instanceof RuleError) rejected++;
      else throw e;
    }
  }
  if (rows.length > 0) {
    await sql`insert into farm.location_pings ${
      sql(rows, "employee_id", "work_session_id", "kind", "latitude", "longitude", "accuracy_m", "recorded_at", "ip_address")
    }`;
  }
  return { accepted: rows.length, rejected };
}

// ---------------------------------------------------------------- manager view helpers

export async function staffStatus(sql: Sql, employee: Row) {
  const [session, [last], [lastPosition], consent, [kyc]] = await Promise.all([
    openSession(sql, employee.id),
    sql`select * from farm.location_pings where employee_id = ${employee.id} order by received_at desc limit 1`,
    sql`select * from farm.location_pings where employee_id = ${employee.id} and kind = 'POSITION'
        order by received_at desc limit 1`,
    hasConsent(sql, employee.id),
    sql`select status from farm.kyc_profiles where employee_id = ${employee.id}`,
  ]);
  const staleMs = cfg().locationStaleAfterSeconds * 1000;
  let state: string;
  if (!session) state = "Off shift";
  else if (!last || Date.now() - new Date(last.received_at).getTime() > staleMs) state = "No recent location";
  else if (last.kind === "PERMISSION_DENIED") state = "Location blocked on device";
  else state = "Location active";
  return {
    session, last, lastPosition, state, consent,
    kycStatus: (kyc?.status ?? "NOT_SUBMITTED") as string,
  };
}
