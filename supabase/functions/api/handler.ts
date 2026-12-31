// JSON API used by the Android app. Business rules live in _shared; this file only translates HTTP.
// Paths and response shapes match the app: <base>/api/v1/<route>/ with a Bearer token.
import {
  canSupervise, clockIn, clockOut, displayName, type Employee, hasConsent, KYC_ID_TYPES, openSession,
  recordPings, reviewKyc, revealIdNumber, type Role, setLocationConsent, staffStatus, submitKyc,
  type UploadedImage,
} from "../_shared/accounts.ts";
import { audit, type Ctx, clientIp } from "../_shared/audit.ts";
import { cfg } from "../_shared/config.ts";
import { dummyHash, hashPassword, randomToken, sha256Hex, timingSafeEqual, verifyPassword } from "../_shared/crypto.ts";
import { db, type Row, type Sql } from "../_shared/db.ts";
import { BadRequest, isUniqueViolation, NotFound, ProviderError, RuleError } from "../_shared/errors.ts";
import * as sales from "../_shared/sales.ts";
import { storage } from "../_shared/storage.ts";
import { checkConnection } from "../_shared/payclaim.ts";
import { sendEmail } from "../_shared/email.ts";
import {
  approveReset, completeReset, denyReset, pendingResets, requestReset, resetRequestUsername, setPasswordForRequest,
} from "../_shared/resets.ts";
import {
  creditStatus, emailStatus, flockPricesStatus, getEmailSettings, getReceivingNumber, payclaimStatus, saveCreditSettings, saveEmailSettings, saveFlockPrices, savePayclaimSettings,
} from "../_shared/settings.ts";
import { webhookHandler } from "../_shared/webhook.ts";
import {
  approveRequest, createProduct, dailyStock, listProducts, listRequests, lowStockAlerts, rejectRequest, submitProduction, submitRequest,
  updateProduct,
} from "../_shared/stock.ts";
import {
  approveFlockRequest, createFlock, flockDaily, flockFeed, flockHealth, flockProfit, flockWeight, listFlockRequests, listFlocks,
  recordFeed, recordHealth, recordWeight, rejectFlockRequest, submitFlockRecord, updateFlock,
} from "../_shared/flocks.ts";
import { flockInsights, recordOperation, resolveOperation, saveTargets, farmHealthAlerts, farmOperationsAlerts } from "../_shared/insights.ts";
import { flockEnvironment, recordEnvironment } from "../_shared/environment.ts";
import { getWorkplace, saveWorkplace } from "../_shared/workplace.ts";
import { expenseOptions, listExpenses, recordExpense, voidExpense } from "../_shared/expenses.ts";
import { buildReport, dateRange, REPORTS, type ReportName } from "../_shared/reports.ts";

// ---------------------------------------------------------------- helpers

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });

const fail = (message: string, status = 400, extra: Record<string, unknown> = {}): Response =>
  json({ error: message, ...extra }, status);

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

interface Call {
  req: Request;
  sql: Sql;
  ctx: Ctx;
  params: string[];
  user: Employee; // set for authenticated routes
  tokenId: number;
  body(): Promise<Row>;
}

type Handler = (c: Call) => Promise<Response>;

interface Route {
  method: string;
  regex: RegExp;
  roles: Role[] | "public";
  handler: Handler;
}

const routes: Route[] = [];

function route(method: string, pattern: string, roles: Role[] | "public", handler: Handler) {
  const source = pattern
    .split("/")
    .map((part) => (part === ":id" ? "(\\d+)" : part === ":which" ? "([a-z]+)" : part))
    .join("/");
  routes.push({ method, regex: new RegExp(`^${source}$`), roles, handler });
}

const CASHIER: Role[] = ["CASHIER"];
/** Cashiers and managers clock in and out and share their location during a shift; the CEO monitors them. */
const SHIFT_ROLES: Role[] = ["CASHIER", "MANAGER"];
const MANAGERS: Role[] = ["MANAGER", "CEO"];
const CEO_ONLY: Role[] = ["CEO"];
/** What the approval did to stock, in plain words for the CEO. */
function eggStockMessage(stock: { added: Row[]; missing: string[] }): string {
  const added = (stock?.added || []).map((a) => `${String(a.quantity).replace(/\.00$/, "")} ${a.unit} of ${a.product}`);
  const missing = (stock?.missing || []).map((m) => `${m} eggs`);
  return [
    added.length ? `Approved. Added to stock: ${added.join(", ")}.` : "Approved.",
    missing.length ? `No egg product is set up for ${missing.join(" and ")}, so those eggs were not added to stock. Add one under Products and prices, then load them by hand.` : "",
  ].filter(Boolean).join(" ");
}
const ANY: Role[] = [];

async function readJson(req: Request): Promise<Row> {
  const text = await req.text();
  if (!text.trim()) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BadRequest("Request body must be valid JSON.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new BadRequest("Request body must be a JSON object.");
  }
  return data as Row;
}

// ---------------------------------------------------------------- shared state shapes

async function myState(sql: Sql, user: Employee): Promise<Row> {
  const c = cfg();
  const workplace = await getWorkplace(sql);
  const [kyc] = await sql`select status, review_note from farm.kyc_profiles where employee_id = ${user.id}`;
  const session = user.role === "CASHIER" || user.role === "MANAGER" ? await openSession(sql, user.id) : undefined;
  return {
    user: { id: user.id, username: user.username, name: displayName(user), role: user.role },
    kyc: { status: kyc?.status ?? "NOT_SUBMITTED", note: kyc?.review_note ?? "" },
    location_consent: await hasConsent(sql, user.id),
    clocked_in: !!session,
    clock_in_at: iso(session?.clock_in_at),
    policy: {
      require_kyc: c.requireKycApprovedForPos,
      require_location: c.requireLocationForShift || !!workplace,
      workplace_configured: !!workplace,
      workplace: user.role === "CEO" ? workplace : null,
      ping_interval_seconds: c.locationPingIntervalSeconds,
      max_batch: c.locationMaxBatch,
      receiving_number: await getReceivingNumber(sql),
    },
  };
}

// ---------------------------------------------------------------- auth

async function lockedOut(sql: Sql, username: string): Promise<boolean> {
  const c = cfg();
  const [row] = await sql`
    select count(*)::int as n from farm.audit_events
    where action = 'auth.login_failed' and detail->>'username' = ${username}
      and created_at >= now() - make_interval(mins => ${c.apiLoginLockoutMinutes}::int)`;
  return row.n >= c.apiLoginMaxFailures;
}

route("POST", "auth/login", "public", async ({ sql, ctx, body }) => {
  const b = await body();
  const username = String(b.username ?? "").slice(0, 150).trim().toLowerCase();
  const password = String(b.password ?? "");
  const role = String(b.role ?? "");
  if (await lockedOut(sql, username)) {
    return fail("Too many failed attempts. Try again later or ask your manager.", 429);
  }
  const [user] = await sql`select * from farm.employees where lower(username) = ${username}`;
  // Always do the password work so timing does not reveal whether the username exists.
  const passwordOk = await verifyPassword(password, user ? user.password_hash : await dummyHash());
  // The chosen role is a hint only; it has to match the role on the account.
  if (!user || !passwordOk || !user.is_active || user.role !== role) {
    await audit(sql, null, "auth.login_failed", { detail: { username, role }, ctx });
    return fail("Those details do not match an active account for that role.", 401);
  }
  const key = randomToken(32);
  const days = cfg().apiTokenDays;
  const device = String(b.device_name ?? "").slice(0, 80);
  const expiresAt = await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    // One active device per employee: signing in revokes the earlier tokens.
    const [current] = await q`select password_hash, role, is_active from farm.employees where id = ${user.id} for update`;
    if (!current || !current.is_active || current.password_hash !== user.password_hash || current.role !== user.role) throw new RuleError("Account changed. Sign in again.", 401);
    await q`update farm.api_tokens set revoked_at = now() where employee_id = ${user.id} and revoked_at is null`;
    const [token] = await q`
      insert into farm.api_tokens (employee_id, key_hash, device_name, expires_at)
      values (${user.id}, ${await sha256Hex(key)}, ${device}, now() + make_interval(days => ${days}::int))
      returning id, expires_at`;
    await audit(q, user.id, "auth.api_login", {
      targetType: "ApiToken", targetId: token.id, detail: { device }, ctx,
    });
    return token.expires_at as Date;
  }) as unknown as Date;
  return json({
    token: key, expires_at: iso(expiresAt),
    user: { id: user.id, username: user.username, name: displayName(user), role: user.role },
  });
});

route("POST", "auth/logout", ANY, async ({ sql, user, tokenId, ctx }) => {
  await sql`update farm.api_tokens set revoked_at = now() where id = ${tokenId}`;
  await audit(sql, user.id, "auth.api_logout", { ctx });
  return json({ ok: true });
});

route("GET", "me", ANY, async ({ sql, user }) => json(await myState(sql, user)));

// ---------------------------------------------------------------- cashier: KYC, consent, shift

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

async function readImage(form: FormData, field: string, errors: Record<string, string[]>): Promise<UploadedImage | null> {
  const file = form.get(field);
  if (!(file instanceof File) || file.size === 0) {
    errors[field] = ["This field is required."];
    return null;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    errors[field] = ["Image must be 5 MB or smaller."];
    return null;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Trust the file's first bytes, not the name or the type the client claims.
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (!jpeg && !png) {
    errors[field] = ["Upload a JPEG or PNG photo."];
    return null;
  }
  return { bytes, contentType: png ? "image/png" : "image/jpeg" };
}

route("POST", "kyc", CASHIER, async ({ req, sql, user, ctx }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("Send the KYC details as a multipart form.", 400);
  }
  const errors: Record<string, string[]> = {};
  const text = (name: string, max: number): string => {
    const v = String(form.get(name) ?? "").trim();
    if (!v) errors[name] = ["This field is required."];
    else if (v.length > max) errors[name] = [`Ensure this value has at most ${max} characters.`];
    return v;
  };
  const legal_name = text("legal_name", 150);
  const residential_address = text("residential_address", 255);
  const emergency_contact_name = text("emergency_contact_name", 150);
  const emergency_contact_phone = text("emergency_contact_phone", 20);
  const id_number = text("id_number", 40);
  const id_type = String(form.get("id_type") ?? "");
  if (!KYC_ID_TYPES.includes(id_type)) errors.id_type = ["Select a valid ID type."];

  const dob = String(form.get("date_of_birth") ?? "").trim();
  const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  const dobDate = dobMatch ? new Date(`${dob}T00:00:00Z`) : null;
  if (!dobDate || Number.isNaN(dobDate.getTime()) || dobDate.toISOString().slice(0, 10) !== dob) {
    errors.date_of_birth = ["Enter a valid date (YYYY-MM-DD)."];
  } else {
    const years = (Date.now() - dobDate.getTime()) / (365.25 * 86_400_000);
    if (years < 18 || years > 80) errors.date_of_birth = ["Enter a valid date of birth (18 or older)."];
  }

  const idFront = await readImage(form, "id_front", errors);
  const selfie = await readImage(form, "selfie", errors);
  if (Object.keys(errors).length > 0 || !idFront || !selfie) {
    return fail("Please fix the highlighted details.", 400, { fields: errors });
  }
  await submitKyc(sql, storage(), user, {
    legal_name, date_of_birth: dob, residential_address, emergency_contact_name,
    emergency_contact_phone, id_type, id_number,
  }, idFront, selfie, ctx);
  return json(await myState(sql, user));
});

route("POST", "location/consent", SHIFT_ROLES, async ({ sql, user, ctx, body }) => {
  const b = await body();
  await setLocationConsent(sql, user, b.granted === true, ctx);
  return json(await myState(sql, user));
});

route("POST", "settings/workplace", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  await saveWorkplace(sql, user.id, await body(), ctx);
  return json(await myState(sql, user));
});

route("POST", "shift/clock-in", SHIFT_ROLES, async ({ sql, user, ctx, body }) => {
  const b = await body();
  await clockIn(sql, user, b.latitude, b.longitude, ctx, b);
  return json(await myState(sql, user));
});

route("POST", "shift/clock-out", SHIFT_ROLES, async ({ sql, user, ctx, body }) => {
  const b = await body();
  await clockOut(sql, user, b.latitude, b.longitude, ctx);
  return json(await myState(sql, user));
});

/** Batch upload so points buffered while offline arrive with their real device times. */
route("POST", "location/points", SHIFT_ROLES, async ({ sql, user, ctx, body }) => {
  const b = await body();
  const max = cfg().locationMaxBatch;
  if (!Array.isArray(b.points) || b.points.length === 0) return fail("Send a non-empty list called points.");
  if (b.points.length > max) return fail(`At most ${max} points per upload.`);
  // 200 even when some are rejected: the app should drop them rather than retry forever.
  return json(await recordPings(sql, user, b.points, ctx));
});

// ---------------------------------------------------------------- cashier: sales

/** The sale must exist and belong to this cashier; anything else looks like "not found". */
async function ownSale(sql: Sql, user: Employee, id: number): Promise<number> {
  const [sale] = await sql`select id, cashier_id from farm.sales where id = ${id}`;
  if (!sale || sale.cashier_id !== user.id) throw new NotFound();
  await sales.expireStalePayments(sql, id);
  return id;
}

route("GET", "sales", CASHIER, async ({ sql, user }) => {
  const session = await openSession(sql, user.id);
  if (!session) return json({ sales: [] });
  const ids = await sql`select id from farm.sales where work_session_id = ${session.id}
                        order by created_at desc, id desc limit 50`;
  return json({ sales: await Promise.all(ids.map((r) => sales.saleJson(sql, r.id))) });
});

route("POST", "sales", CASHIER, async ({ sql, user, ctx, body }) => {
  const b = await body();
  if (!Array.isArray(b.items)) return fail("items must be a list.");
  const id = await sales.createSale(
    sql, user, b.items.filter((i): i is Row => !!i && typeof i === "object" && !Array.isArray(i)),
    String(b.customer_name ?? ""), String(b.customer_phone ?? ""), ctx, b.credit === true,
  );
  return json(await sales.saleJson(sql, id), 201);
});

route("GET", "sales/:id", CASHIER, async ({ sql, user, params }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/pay/cash", CASHIER, async ({ sql, user, ctx, params, body }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  const b = await body();
  await sales.recordCashPayment(sql, id, user, b.tendered, ctx);
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/pay/momo-code", CASHIER, async ({ sql, user, ctx, params }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  await sales.startMomoReference(sql, id, user, ctx);
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/pay/momo-claim", CASHIER, async ({ sql, user, ctx, params, body }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  const b = await body();
  await sales.claimMomoByTransactionId(sql, id, user, String(b.transaction_id ?? ""), ctx);
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/momo/cancel", CASHIER, async ({ sql, user, ctx, params }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  await sales.cancelPendingMomo(sql, id, user, ctx);
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/momo/recheck", CASHIER, async ({ sql, user, ctx, params }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  await sales.recheckMomoCode(sql, id, user, ctx);
  return json(await sales.saleJson(sql, id));
});

route("POST", "sales/:id/cancel", CASHIER, async ({ sql, user, ctx, params }) => {
  const id = await ownSale(sql, user, Number(params[0]));
  await sales.cancelSale(sql, id, user, ctx);
  return json(await sales.saleJson(sql, id));
});

// ---------------------------------------------------------------- manager / CEO

/** A CEO sees every cashier; a manager sees only the cashiers assigned to them. */
async function visibleCashier(sql: Sql, user: Employee, id: number): Promise<Row> {
  const isCeo = user.role === "CEO";
  const [row] = await sql`select * from farm.employees
    where id = ${id} and role = 'CASHIER' and (${isCeo} or reports_to = ${user.id})`;
  if (!row) throw new NotFound();
  return row;
}

/** The CEO may open any manager or cashier to see shifts and locations; a manager only their own cashiers. */
async function visibleMonitored(sql: Sql, user: Employee, id: number): Promise<Row> {
  const isCeo = user.role === "CEO";
  const [row] = await sql`select * from farm.employees
    where id = ${id} and (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${user.id})`;
  if (!row) throw new NotFound();
  return row;
}

const positionJson = (p: Row | undefined) =>
  p ? { latitude: String(p.latitude), longitude: String(p.longitude), accuracy_m: p.accuracy_m, at: iso(p.received_at) } : null;

async function staffRow(sql: Sql, e: Row): Promise<Row> {
  const s = await staffStatus(sql, e);
  return {
    id: e.id, username: e.username, name: displayName(e), role: e.role,
    kyc_status: s.kycStatus, location_consent: s.consent, state: s.state,
    on_shift: !!s.session, clock_in_at: iso(s.session?.clock_in_at),
    last_event_at: iso(s.last?.received_at), last_position: positionJson(s.lastPosition),
  };
}

route("GET", "staff", MANAGERS, async ({ sql, user }) => {
  const isCeo = user.role === "CEO";
  const cashiers = await sql`select * from farm.employees
    where (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${user.id})
    order by (role = 'MANAGER') desc, full_name, username`;
  return json({ staff: await Promise.all(cashiers.map((c) => staffRow(sql, c))) });
});

// One round-trip for the home screen: all the overview sections at once, each degrading on its own.
route("GET", "home", MANAGERS, async ({ req, sql, user }) => {
  const isCeo = user.role === "CEO";
  const date = new URL(req.url).searchParams.get("date") ?? undefined;
  const staffList = async () => {
    const cashiers = await sql`select * from farm.employees
      where (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${user.id})
      order by (role = 'MANAGER') desc, full_name, username`;
    return await Promise.all(cashiers.map((c) => staffRow(sql, c)));
  };
  const r = await Promise.allSettled([
    staffList(), listFlocks(sql), flockDaily(sql, date), listFlockRequests(sql, user),
    lowStockAlerts(sql), farmHealthAlerts(sql), farmOperationsAlerts(sql),
  ]);
  const v = (i: number) => (r[i].status === "fulfilled" ? (r[i] as PromiseFulfilledResult<unknown>).value : null);
  return json({ staff: v(0), flocks: v(1), daily: v(2), requests: v(3), alerts: v(4), vaccines: v(5), operations: v(6) });
});

route("GET", "staff/:id", MANAGERS, async ({ sql, user, params }) => {
  const employee = await visibleMonitored(sql, user, Number(params[0]));
  const [row, shifts, pings, [kyc]] = await Promise.all([
    staffRow(sql, employee),
    sql`select clock_in_at, clock_out_at, clock_in_latitude, clock_in_longitude,
            (select accuracy_m from farm.location_pings p where p.work_session_id = work_sessions.id and p.kind = 'POSITION' order by p.id limit 1) as clock_in_accuracy_m,
          (extract(epoch from (coalesce(clock_out_at, now()) - clock_in_at)) / 60)::int as minutes
        from farm.work_sessions where employee_id = ${employee.id} order by clock_in_at desc limit 30`,
    sql`select * from farm.location_pings where employee_id = ${employee.id}
        order by received_at desc limit 100`,
    sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`,
  ]);
  return json({
    ...row,
    shifts: shifts.map((s) => ({ clock_in_at: iso(s.clock_in_at), clock_out_at: iso(s.clock_out_at), clock_in_latitude: s.clock_in_latitude == null ? null : String(s.clock_in_latitude), clock_in_longitude: s.clock_in_longitude == null ? null : String(s.clock_in_longitude), clock_in_accuracy_m: s.clock_in_accuracy_m, minutes: s.minutes })),
    events: pings.map((p) => ({
      kind: p.kind, at: iso(p.received_at),
      latitude: p.latitude === null ? null : String(p.latitude),
      longitude: p.longitude === null ? null : String(p.longitude),
      accuracy_m: p.accuracy_m,
    })),
    kyc: !kyc ? null : {
      status: kyc.status, legal_name: kyc.legal_name,
      date_of_birth: kyc.date_of_birth ? new Date(kyc.date_of_birth).toISOString().slice(0, 10) : null,
      address: kyc.residential_address,
      emergency_contact: `${kyc.emergency_contact_name}, ${kyc.emergency_contact_phone}`,
      id_type: kyc.id_type, id_last4: kyc.id_number_last4,
      submitted_at: iso(kyc.submitted_at), note: kyc.review_note,
    },
  });
});

route("POST", "staff/:id/kyc/decision", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const employee = await visibleCashier(sql, user, Number(params[0]));
  const b = await body();
  const status = await reviewKyc(sql, user, employee.id, b.decision === "approve", String(b.note ?? ""), ctx);
  return json({ status });
});

/** Full ID number on demand, as a POST so it is never cached or logged in a URL. Audited. */
route("POST", "staff/:id/kyc/reveal-id", MANAGERS, async ({ sql, user, ctx, params }) => {
  const employee = await visibleCashier(sql, user, Number(params[0]));
  const [kyc] = await sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`;
  if (!kyc || !kyc.id_number_encrypted) throw new NotFound();
  return json({ id_number: await revealIdNumber(sql, user, kyc, ctx) });
});

route("GET", "staff/:id/kyc/:which", MANAGERS, async ({ sql, user, ctx, params }) => {
  const employee = await visibleCashier(sql, user, Number(params[0]));
  const which = params[1];
  const [kyc] = await sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`;
  const path = which === "id" ? kyc?.id_front_path : which === "selfie" ? kyc?.selfie_path : "";
  if (!kyc || !path) throw new NotFound();
  const file = await storage().get(path);
  if (!file) throw new NotFound();
  await audit(sql, user.id, "kyc.document_viewed", {
    targetType: "KycProfile", targetId: kyc.id, detail: { which }, ctx,
  });
  return new Response(file.bytes as BodyInit, {
    status: 200, headers: { "Content-Type": file.contentType, "Cache-Control": "private, no-store" },
  });
});

// ---------------------------------------------------------------- staff accounts (replaces Django admin)

const USERNAME_RE = /^[A-Za-z0-9._@+-]{3,150}$/;

function checkNewPassword(password: string, username: string): void {
  if (password.length < 10) throw new BadRequest("The password must be at least 10 characters.");
  if (password.length > 200) throw new BadRequest("The password is too long.");
  if (password.toLowerCase() === username.toLowerCase()) {
    throw new BadRequest("The password cannot be the same as the username.");
  }
}

route("POST", "staff", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  const b = await body();
  const username = String(b.username ?? "").trim();
  const password = String(b.password ?? "");
  const role = String(b.role ?? "CASHIER") as Role;
  if (!USERNAME_RE.test(username)) {
    throw new BadRequest("Username must be 3 to 150 characters: letters, digits and . _ @ + -");
  }
  checkNewPassword(password, username);
  if (role !== "CASHIER" && role !== "MANAGER") throw new BadRequest("Role must be CASHIER or MANAGER.");

  let reportsTo: number | null = null;
  if (role === "CASHIER") {
    const requested = Number(b.reports_to);
    reportsTo = Number.isInteger(requested) ? requested : -1;
    const [mgr] = await sql`select id from farm.employees where id = ${reportsTo} and role = 'MANAGER' and is_active`;
    if (!mgr) throw new BadRequest("Choose the manager this cashier reports to.");
  }
  const hash = await hashPassword(password);
  try {
    const [created] = await sql`
      insert into farm.employees (username, password_hash, role, full_name, phone, branch, reports_to)
      values (${username}, ${hash}, ${role}, ${String(b.full_name ?? "").trim().slice(0, 150)},
              ${String(b.phone ?? "").trim().slice(0, 20)}, ${String(b.branch ?? "").trim().slice(0, 80)}, ${reportsTo})
      returning id`;
    await audit(sql, user.id, "staff.created", {
      targetType: "FarmEmployee", targetId: created.id, detail: { username, role }, ctx,
    });
    return json({ id: created.id, username, role }, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new RuleError("That username is already taken.");
    throw e;
  }
});

async function supervisedEmployee(sql: Sql, user: Employee, id: number): Promise<Row> {
  const [target] = await sql`select * from farm.employees where id = ${id}`;
  if (!target || !canSupervise(user, target as unknown as Employee)) throw new NotFound();
  return target;
}

route("POST", "staff/:id/reset-password", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const target = await supervisedEmployee(sql, user, Number(params[0]));
  const b = await body();
  const password = String(b.password ?? "");
  checkNewPassword(password, target.username);
  const hash = await hashPassword(password);
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await q`update farm.employees set password_hash = ${hash} where id = ${target.id}`;
    await q`update farm.api_tokens set revoked_at = now() where employee_id = ${target.id} and revoked_at is null`;
    await audit(q, user.id, "staff.password_reset", { targetType: "FarmEmployee", targetId: target.id, ctx });
  });
  return json({ ok: true });
});

route("POST", "staff/:id/role", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const id = Number(params[0]);
  if (id === user.id) throw new BadRequest("You cannot change your own role.");
  const [target] = await sql`select id, username, role from farm.employees where id = ${id}`;
  if (!target) throw new NotFound("That person was not found.");
  if (target.role === "DEVELOPER") throw new BadRequest("The owner's role cannot be changed here.");
  const b = await body();
  const role = String(b.role ?? "");
  const allowed = ["CEO", "MANAGER", "CASHIER"];
  if (!allowed.includes(role)) throw new BadRequest(`Role must be one of: ${allowed.join(", ")}.`);
  if (role === target.role) throw new BadRequest("That person already has this role.");
  if (target.role === "MANAGER" && role !== "MANAGER") {
    const [c] = await sql`select count(*)::int as n from farm.employees where reports_to = ${id} and role = 'CASHIER' and is_active`;
    if (c.n > 0) throw new RuleError("Move this manager's cashiers to another manager first, then change the role.");
  }
  let reportsTo: number | null = null;
  if (role === "CASHIER") {
    const requested = Number(b.reports_to);
    reportsTo = Number.isInteger(requested) ? requested : -1;
    if (reportsTo === id) throw new BadRequest("A cashier cannot report to themselves.");
    const [mgr] = await sql`select id from farm.employees where id = ${reportsTo} and role = 'MANAGER' and is_active`;
    if (!mgr) throw new BadRequest("Choose the production manager this cashier will report to.");
  }
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await q`update farm.employees set role = ${role}, reports_to = ${reportsTo} where id = ${id}`;
    await q`update farm.api_tokens set revoked_at = now() where employee_id = ${id} and revoked_at is null`;
    await audit(q, user.id, "staff.role_changed", { targetType: "FarmEmployee", targetId: id, detail: { from: target.role, to: role }, ctx });
  });
  return json({ ok: true, role });
});

route("POST", "staff/:id/active", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const target = await supervisedEmployee(sql, user, Number(params[0]));
  const b = await body();
  const active = b.active === true;
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await q`update farm.employees set is_active = ${active} where id = ${target.id}`;
    if (!active) {
      await q`update farm.api_tokens set revoked_at = now() where employee_id = ${target.id} and revoked_at is null`;
    }
    await audit(q, user.id, active ? "staff.activated" : "staff.suspended", {
      targetType: "FarmEmployee", targetId: target.id, ctx,
    });
  });
  return json({ ok: true, active });
});

// ---------------------------------------------------------------- team list

/** A CEO sees everyone else; a manager sees the cashiers assigned to them. */
route("GET", "team", MANAGERS, async ({ sql, user }) => {
  const isCeo = user.role === "CEO";
  const rows = await sql`select id, username, full_name, role, branch, is_active, reports_to
    from farm.employees where id <> ${user.id} and (${isCeo} or reports_to = ${user.id})
    order by case role when 'MANAGER' then 0 else 1 end, full_name, username`;
  return json({
    team: rows.map((r) => ({
      id: r.id, username: r.username, name: displayName(r), role: r.role, branch: r.branch,
      active: r.is_active, reports_to: r.reports_to,
    })),
  });
});

// ---------------------------------------------------------------- Pay and Claim settings (CEO only)

route("GET", "settings/payclaim", CEO_ONLY, async ({ sql }) => json(await payclaimStatus(sql)));

route("POST", "settings/payclaim", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  await savePayclaimSettings(sql, user.id, await body(), ctx);
  return json(await payclaimStatus(sql));
});

route("POST", "settings/payclaim/test", CEO_ONLY, async () => json(await checkConnection()));

/** Pay and Claim posts payment events here. Authenticated by the signature, not by a sign-in. */
route("POST", "webhooks/payclaim", "public", ({ req }) => webhookHandler(req));

// ---------------------------------------------------------------- email setup (CEO only)

route("GET", "settings/email", CEO_ONLY, async ({ sql }) => json(await emailStatus(sql)));

route("POST", "settings/email", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  await saveEmailSettings(sql, user.id, await body(), ctx);
  return json(await emailStatus(sql));
});

route("GET", "settings/credit", CEO_ONLY, async ({ sql }) => json(await creditStatus(sql)));

route("POST", "settings/credit", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  await saveCreditSettings(sql, user.id, await body(), ctx);
  return json(await creditStatus(sql));
});

route("GET", "settings/flock-prices", MANAGERS, async ({ sql }) => json(await flockPricesStatus(sql)));

route("POST", "settings/flock-prices", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  await saveFlockPrices(sql, user.id, await body(), ctx);
  return json(await flockPricesStatus(sql));
});

route("POST", "settings/email/test", CEO_ONLY, async ({ sql }) => {
  const { ceoEmail } = await getEmailSettings(sql);
  if (!ceoEmail) return json({ ok: false, message: "Save your email address first." });
  try {
    await sendEmail(sql, ceoEmail, "Eastward Farms test email", "This is a test. Email from Eastward Farms is working.");
  } catch (e) {
    if (e instanceof ProviderError) return json({ ok: false, message: e.message });
    throw e;
  }
  return json({ ok: true, message: `Test email sent to ${ceoEmail}. Check your inbox and spam folder.` });
});

// ---------------------------------------------------------------- forgotten passwords

const FORGOT_REPLY = "Request received. If that account exists, the CEO will see it. Once approved, you will be given a code.";

/** Anyone can ask. The reply is the same whether or not the account exists. */
route("POST", "auth/forgot", "public", async ({ sql, ctx, body }) => {
  const b = await body();
  const username = String(b.username ?? "").slice(0, 150);
  const role = String(b.role ?? "");
  await requestReset(sql, username, role, ctx);
  const message = role === "CEO"
    ? "If a recovery email is saved, a code has been sent to it. It works for 30 minutes."
    : FORGOT_REPLY;
  return json({ ok: true, message });
});

route("POST", "auth/reset", "public", async ({ sql, ctx, body }) => {
  const b = await body();
  const username = String(b.username ?? "").slice(0, 150).trim();
  const password = String(b.password ?? "");
  checkNewPassword(password, username);
  await completeReset(sql, username, String(b.code ?? ""), password, ctx);
  return json({ ok: true, message: "Password changed. Sign in with the new password." });
});

route("GET", "resets", CEO_ONLY, async ({ sql }) => {
  const rows = await pendingResets(sql);
  return json({
    requests: rows.map((r) => ({
      id: r.id, username: r.username, name: displayName(r), role: r.role, requested_at: iso(r.created_at),
    })),
  });
});

route("POST", "resets/:id/approve", CEO_ONLY, async ({ sql, user, ctx, params }) => {
  await approveReset(sql, user, Number(params[0]), ctx);
  return json({ ok: true, message: "Approved. The code was emailed to you. Give it to the person." });
});

/** The CEO types a new password for the person right here. No code or email involved. */
route("POST", "resets/:id/set-password", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  const password = String(b.password ?? "");
  const username = await resetRequestUsername(sql, Number(params[0]));
  checkNewPassword(password, username);
  await setPasswordForRequest(sql, user, Number(params[0]), password, ctx);
  return json({ ok: true, message: "Password set. Tell the person the new password. They are signed out of other devices." });
});

route("POST", "resets/:id/deny", CEO_ONLY, async ({ sql, user, ctx, params }) => {
  await denyReset(sql, user, Number(params[0]), ctx);
  return json({ ok: true });
});

// ---------------------------------------------------------------- products and stock

/** Cashiers get the sellable list (in stock, CEO prices). Managers and the CEO see everything with quantities. */
route("GET", "products", ANY, async ({ sql, user }) =>
  json({ products: await listProducts(sql, user.role === "CASHIER") }));

// Inventory alerts are visible to farm managers and the CEO, never to cashiers.
route("GET", "stock/alerts", MANAGERS, async ({ sql }) =>
  json({ alerts: await lowStockAlerts(sql) }));

route("POST", "products", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  const id = await createProduct(sql, user, await body(), ctx);
  return json({ id }, 201);
});

route("POST", "products/:id", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  await updateProduct(sql, user, Number(params[0]), await body(), ctx);
  return json({ ok: true });
});

route("GET", "stock/requests", MANAGERS, async ({ sql, user }) =>
  json({ requests: await listRequests(sql, user) }));

/** Only the CEO records stock by hand. The production manager's eggs reach stock through the daily flock
 *  record once the CEO approves it (_shared/stock.ts eggsIntoStock), so the eggs are typed once. */
route("POST", "stock/requests", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  const id = await submitRequest(sql, user, await body(), ctx);
  return json({
    id,
    message: user.role === "CEO"
      ? "Stock recorded."
      : "Sent to the CEO. It cannot be sold until the CEO approves it.",
  }, 201);
});

route("POST", "stock/requests/:id/approve", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await approveRequest(sql, user, Number(params[0]), b.quantity, ctx);
  return json({ ok: true });
});

route("POST", "stock/requests/:id/withdraw", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await rejectRequest(sql, user, Number(params[0]), String(b.note ?? ""), ctx, true);
  return json({ ok: true });
});
route("POST", "stock/requests/:id/reject", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await rejectRequest(sql, user, Number(params[0]), String(b.note ?? ""), ctx);
  return json({ ok: true });
});

/** The daily production sheet: opening is worked out from the ledger, the manager only enters what happened. */
route("GET", "flocks", MANAGERS, async ({ sql }) => json({ flocks: await listFlocks(sql) }));
route("POST", "flocks", CEO_ONLY, async ({ sql, user, ctx, body }) => json({ id: await createFlock(sql, user, await body(), ctx) }, 201));
route("GET", "flocks/daily", MANAGERS, async ({ req, sql }) =>
  json({ flocks: await flockDaily(sql, new URL(req.url).searchParams.get("date")) }));
route("POST", "flocks/record", MANAGERS, async ({ sql, user, ctx, body }) => {
  const n = await submitFlockRecord(sql, user, await body(), ctx);
  return json({
    count: n,
    message: user.role === "CEO" ? "Flock record saved." : `Flock record sent to the CEO (${n} ${n === 1 ? "flock" : "flocks"}). It counts once the CEO approves it.`,
  }, 201);
});
route("GET", "flocks/requests", MANAGERS, async ({ sql, user }) => json({ requests: await listFlockRequests(sql, user) }));
route("POST", "flocks/requests/:id/approve", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const stock = await approveFlockRequest(sql, user, Number(params[0]), await body(), ctx);
  return json({ ok: true, stock, message: eggStockMessage(stock) });
});
route("POST", "flocks/requests/:id/withdraw", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await rejectFlockRequest(sql, user, Number(params[0]), String(b.note ?? ""), ctx, true);
  return json({ ok: true });
});
route("POST", "flocks/requests/:id/reject", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await rejectFlockRequest(sql, user, Number(params[0]), String(b.note ?? ""), ctx);
  return json({ ok: true });
});
route("GET", "flocks/alerts", MANAGERS, async ({sql}) => json({ vaccines: await farmHealthAlerts(sql), operations: await farmOperationsAlerts(sql) }));
route("GET", "flocks/:id/insights", MANAGERS, async ({sql,params}) => json(await flockInsights(sql,Number(params[0]))));
route("POST", "flocks/:id/operations", MANAGERS, async ({sql,user,ctx,params,body}) => json({id:await recordOperation(sql,user,Number(params[0]),await body(),ctx)},201));
route("POST", "flocks/:id/operations/:id/resolve", MANAGERS, async ({sql,user,ctx,params,body}) => {
  await resolveOperation(sql,user,Number(params[0]),Number(params[1]),await body(),ctx); return json({ok:true});
});
route("POST", "flocks/:id/targets", CEO_ONLY, async ({sql,user,ctx,params,body}) => {
  await saveTargets(sql,user,Number(params[0]),await body(),ctx); return json({ok:true});
});
route("GET", "flocks/:id/feed", MANAGERS, async ({ sql, params }) => json(await flockFeed(sql, Number(params[0]))));
route("POST", "flocks/:id/feed", MANAGERS, async ({ sql, user, ctx, params, body }) =>
  json({ id: await recordFeed(sql, user, Number(params[0]), await body(), ctx) }, 201));
route("GET", "flocks/:id/environment", MANAGERS, async ({ sql, params }) => json(await flockEnvironment(sql, Number(params[0]))));
route("POST", "flocks/:id/environment", MANAGERS, async ({ sql, user, ctx, params, body }) =>
  json({ id: await recordEnvironment(sql, user, Number(params[0]), await body(), ctx) }, 201));
route("GET", "flocks/:id/health", MANAGERS, async ({ sql, params }) => json(await flockHealth(sql, Number(params[0]))));
route("POST", "flocks/:id/health", MANAGERS, async ({ sql, user, ctx, params, body }) =>
  json({ id: await recordHealth(sql, user, Number(params[0]), await body(), ctx) }, 201));
route("GET", "flocks/:id/weight", MANAGERS, async ({ sql, params }) => json(await flockWeight(sql, Number(params[0]))));
route("POST", "flocks/:id/weight", MANAGERS, async ({ sql, user, ctx, params, body }) =>
  json({ id: await recordWeight(sql, user, Number(params[0]), await body(), ctx) }, 201));
route("GET", "flocks/:id/profit", MANAGERS, async ({ sql, params }) => json(await flockProfit(sql, Number(params[0]))));
route("POST", "flocks/:id", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  await updateFlock(sql, user, Number(params[0]), await body(), ctx);
  return json({ ok: true });
});
route("GET", "stock/daily", MANAGERS, async ({ req, sql }) =>
  json({ products: await dailyStock(sql, new URL(req.url).searchParams.get("date")) }));

route("POST", "stock/production", CEO_ONLY, async ({ sql, user, ctx, body }) => {
  const n = await submitProduction(sql, user, await body(), ctx);
  return json({
    count: n,
    message: user.role === "CEO"
      ? "Daily record saved."
      : `Daily record sent to the CEO (${n} ${n === 1 ? "entry" : "entries"}). It cannot be sold until the CEO approves it.`,
  }, 201);
});

// ---------------------------------------------------------------- credit sales

const CREDIT_PEOPLE: Role[] = ["CASHIER", "MANAGER", "CEO"];

route("GET", "credit", CREDIT_PEOPLE, async ({ req, sql, user }) =>
  json({ sales: await sales.creditSales(sql, user, new URL(req.url).searchParams.get("q") ?? "") }));

route("GET", "credit/summary", CREDIT_PEOPLE, async ({ sql, user }) =>
  json(await sales.creditSummary(sql, user)));

route("GET", "credit/:id", CREDIT_PEOPLE, async ({ sql, user, params }) =>
  json(await sales.creditSale(sql, user, Number(params[0]))));

route("POST", "credit/:id/pay/cash", CASHIER, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await sales.recordCreditCash(sql, Number(params[0]), user, b.amount, ctx);
  return json(await sales.creditSale(sql, user, Number(params[0])));
});

route("POST", "credit/:id/pay/momo-claim", CASHIER, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await sales.claimMomoByTransactionId(sql, Number(params[0]), user, String(b.transaction_id ?? ""), ctx,
    { credit: true, amount: b.amount });
  return json(await sales.creditSale(sql, user, Number(params[0])));
});

// ---------------------------------------------------------------- expenditure

route("GET", "expenses/options", MANAGERS, async () => json(expenseOptions()));

route("GET", "expenses", MANAGERS, async ({ req, sql, user }) => {
  const u = new URL(req.url);
  const today = new Date().toISOString().slice(0, 10);
  const from = u.searchParams.get("from") || today.slice(0, 8) + "01";
  const to = u.searchParams.get("to") || today;
  return json({ expenses: await listExpenses(sql, user, from, to) });
});

route("POST", "expenses", MANAGERS, async ({ sql, user, ctx, body }) => {
  const id = await recordExpense(sql, user, await body(), ctx);
  return json({ id, message: "Expense recorded." }, 201);
});

route("POST", "expenses/:id/void", CEO_ONLY, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  await voidExpense(sql, user, Number(params[0]), String(b.reason ?? ""), ctx);
  return json({ ok: true });
});

// ---------------------------------------------------------------- reports (CSV downloads)

route("GET", "reports/:which", MANAGERS, async ({ req, sql, user, ctx, params }) => {
  const which = params[0] as ReportName;
  if (!REPORTS.includes(which)) throw new NotFound();
  const url = new URL(req.url);
  const range = dateRange(url.searchParams.get("from"), url.searchParams.get("to"));
  const { filename, csv } = await buildReport(sql, which, user, range);
  await audit(sql, user.id, "report.downloaded", { targetType: "Report", targetId: which, detail: range, ctx });
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${filename}"`, "X-Filename": filename,
    },
  });
});

// ---------------------------------------------------------------- reconciliation

route("GET", "payments/unmatched", MANAGERS, async ({ sql }) => {
  const rows = await sql`select * from farm.unmatched_provider_payments
    order by resolved, created_at desc limit 200`;
  return json({
    payments: rows.map((r) => ({
      id: r.id, reason: r.reason, transaction_id: r.transaction_id, network: r.network,
      amount: r.amount === null ? null : String(r.amount), payer_name: r.payer_name,
      reference_code: r.reference_code, created_at: iso(r.created_at),
      resolved: r.resolved, resolution_note: r.resolution_note,
    })),
  });
});

route("POST", "payments/unmatched/:id/resolve", MANAGERS, async ({ sql, user, ctx, params, body }) => {
  const b = await body();
  const note = String(b.note ?? "").trim().slice(0, 300);
  if (!note) throw new BadRequest("Write a short note saying how this was settled.");
  const [row] = await sql`update farm.unmatched_provider_payments set resolved = true, resolution_note = ${note}
                          where id = ${Number(params[0])} returning id`;
  if (!row) throw new NotFound();
  await audit(sql, user.id, "payment.unmatched_resolved", { targetType: "UnmatchedProviderPayment", targetId: row.id, ctx });
  return json({ ok: true });
});

// ---------------------------------------------------------------- first-time setup

/**
 * Creates the very first CEO. Only works while BOOTSTRAP_TOKEN is set as a function secret and no
 * CEO exists yet. Remove the secret afterwards.
 */
route("POST", "bootstrap", "public", async ({ req, sql, ctx, body }) => {
  const expected = cfg().bootstrapToken;
  const given = req.headers.get("x-bootstrap-token") ?? "";
  if (!expected || !timingSafeEqual(given, expected)) return fail("Not found.", 404);
  const b = await body();
  const username = String(b.username ?? "").trim();
  const password = String(b.password ?? "");
  if (!USERNAME_RE.test(username)) throw new BadRequest("Username must be 3 to 150 characters.");
  checkNewPassword(password, username);
  const hash = await hashPassword(password);
  const id = await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await q`select pg_advisory_xact_lock(727001)`;
    const [existing] = await q`select 1 as x from farm.employees where role = 'CEO'`;
    if (existing) throw new RuleError("A CEO account already exists. Remove BOOTSTRAP_TOKEN.");
    const [created] = await q`
      insert into farm.employees (username, password_hash, role, full_name)
      values (${username}, ${hash}, 'CEO', ${String(b.full_name ?? "").trim().slice(0, 150)}) returning id`;
    await audit(q, created.id, "staff.bootstrap_ceo", { targetType: "FarmEmployee", targetId: created.id, ctx });
    return created.id as number;
  }) as unknown as number;
  return json({ id, username, role: "CEO" }, 201);
});

// ---------------------------------------------------------------- dispatch

async function authenticate(sql: Sql, req: Request): Promise<{ user: Employee; tokenId: number } | Response> {
  const header = req.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) return fail("Sign in required.", 401);
  const hash = await sha256Hex(header.slice(7).trim());
  const [row] = await sql`
    select t.id as token_id, t.revoked_at, t.expires_at,
           e.id, e.username, e.role, e.full_name, e.branch, e.reports_to, e.is_active
    from farm.api_tokens t join farm.employees e on e.id = t.employee_id
    where t.key_hash = ${hash}`;
  if (!row || row.revoked_at || new Date(row.expires_at) <= new Date() || !row.is_active) {
    return fail("Session expired. Sign in again.", 401);
  }
  // Sliding session: every use pushes the expiry out again, so people who use the app stay signed in
  // and only a long idle gap (or an explicit sign-out or suspension) ends the session.
  await sql`update farm.api_tokens set last_used_at = now(),
              expires_at = greatest(expires_at, now() + make_interval(days => ${cfg().apiTokenDays}::int))
            where id = ${row.token_id}`;
  return {
    tokenId: row.token_id,
    user: {
      id: row.id, username: row.username, role: row.role, full_name: row.full_name,
      branch: row.branch, reports_to: row.reports_to, is_active: row.is_active,
    },
  };
}

export async function handler(req: Request): Promise<Response> {
  try {
    const pathname = new URL(req.url).pathname;
    // Works whether the platform passes "/api/v1/x" or "/functions/v1/api/v1/x".
    const at = pathname.lastIndexOf("/v1/");
    if (at < 0) return fail("Not found.", 404);
    const path = pathname.slice(at + 4).replace(/\/+$/, "");

    let methodAllowed = false;
    for (const r of routes) {
      const m = r.regex.exec(path);
      if (!m) continue;
      if (r.method !== req.method) {
        methodAllowed = true;
        continue;
      }
      const sql = db();
      const base = {
        req, sql, ctx: { ip: clientIp(req) }, params: m.slice(1),
        body: () => readJson(req),
      };
      if (r.roles === "public") {
        return await r.handler({ ...base, user: undefined as unknown as Employee, tokenId: 0 });
      }
      const auth = await authenticate(sql, req);
      if (auth instanceof Response) return auth;
      if (r.roles.length > 0 && !r.roles.includes(auth.user.role)) {
        return fail("You do not have access to this.", 403);
      }
      return await r.handler({ ...base, user: auth.user, tokenId: auth.tokenId });
    }
    return methodAllowed ? fail("Method not allowed.", 405) : fail("Not found.", 404);
  } catch (e) {
    if (e instanceof RuleError) return fail(e.message, e.status, e.extra);
    if (e instanceof ProviderError) return fail(e.message, 502);
    console.error("Unhandled error:", e);
    return fail("Something went wrong on the server. Try again.", 500);
  }
}
