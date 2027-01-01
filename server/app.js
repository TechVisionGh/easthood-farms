// The HTTP layer: an Express app that mirrors every route of the old Deno API, with the same paths and
// the same JSON shapes, so the Android and desktop apps talk to it unchanged. Adds the Developer/Owner
// tier above CEO and the one-time setup link. Business rules live in lib/*; this file only translates HTTP.
import express from "express";
import multer from "multer";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  canSupervise, clockIn, clockOut, displayName, hasConsent, KYC_ID_TYPES, openSession, recordPings, reviewKyc,
  revealIdNumber, setLocationConsent, staffStatus, submitKyc,
} from "./lib/accounts.js";
import { audit, clientIp } from "./lib/audit.js";
import { cfg } from "./lib/config.js";
import { dummyHash, hashPassword, randomToken, sha256Hex, timingSafeEqual, verifyPassword } from "./lib/crypto.js";
import { db } from "./db/sql.js";
import { BadRequest, isUniqueViolation, NotFound, ProviderError, RuleError } from "./lib/errors.js";
import * as sales from "./lib/sales.js";
import { storage } from "./lib/storage.js";
import { checkConnection } from "./lib/payclaim.js";
import { sendEmail } from "./lib/email.js";
import { processWebhook } from "./lib/webhook.js";
import {
  approveReset, completeReset, denyReset, pendingResets, requestReset, resetRequestUsername, setPasswordForRequest,
} from "./lib/resets.js";
import { creditStatus, emailStatus, flockPricesStatus, getEmailSettings, getReceivingNumber, payclaimStatus, saveCreditSettings, saveEmailSettings, saveFlockPrices, savePayclaimSettings } from "./lib/settings.js";
import {
  approveRequest, createProduct, dailyStock, listProducts, listRequests, lowStockAlerts, rejectRequest, submitProduction,
  submitRequest, updateProduct,
} from "./lib/stock.js";
import {
  approveFlockRequest, correctFlockRequest, createFlock, flockDaily, flockFeed, flockHealth, flockProfit, flockWeight, listFlockRequests, listFlocks,
  recordFeed, recordHealth, recordWeight, rejectFlockRequest, submitFlockRecord, updateFlock,
} from "./lib/flocks.js";
import { flockInsights, recordOperation, resolveOperation, saveTargets, farmHealthAlerts, farmOperationsAlerts } from "./lib/insights.js";
import { flockEnvironment, recordEnvironment } from "./lib/environment.js";
import { expenseOptions, listExpenses, recordExpense, voidExpense } from "./lib/expenses.js";
import { buildReport, dailySalesSummary, dateRange, REPORTS } from "./lib/reports.js";

const iso = (d) => (d ? new Date(d).toISOString() : null);
const isCeoLike = (role) => role === "CEO" || role === "DEVELOPER";

// Roles allowed on a route. [] means any signed-in user.
const CASHIER = ["CASHIER"];
const SHIFT_ROLES = ["CASHIER", "MANAGER"];
const MANAGERS = ["MANAGER", "CEO", "DEVELOPER"];
/** What the approval did to stock, in plain words for the CEO. */
export function eggStockMessage(stock) {
  const added = (stock?.added || []).map((a) => `${a.quantity.replace(/\.00$/, "")} ${a.unit} of ${a.product}`);
  const missing = (stock?.missing || []).map((m) => `${m} eggs`);
  return [
    added.length ? `Approved. Added to stock: ${added.join(", ")}.` : "Approved.",
    missing.length ? `No egg product is set up for ${missing.join(" and ")}, so those eggs are awaiting stock. Add the matching product under Products and prices; the system will credit them automatically when safe. Do not enter them again manually.` : "",
  ].filter(Boolean).join(" ");
}
const CEO_PLUS = ["CEO", "DEVELOPER"];
const CREDIT_PEOPLE = ["CASHIER", "MANAGER", "CEO", "DEVELOPER"];
const ANY = [];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 2, fields: 7, fieldSize: 4096, parts: 10 } });
const kycUpload = upload.fields([{ name: "id_front", maxCount: 1 }, { name: "selfie", maxCount: 1 }]);
function receiveKycPhotos(req, res, next) {
  kycUpload(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "Each ID photo and selfie must be 5 MB or smaller. Select a smaller image and try again." });
    return res.status(400).json({ error: "The KYC upload could not be read. Choose both photos again and resubmit." });
  });
}
// APK uploads from the CI build are large, so they stream to a temp file rather than into memory.
const apkUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });

// ---------------------------------------------------------------- shared state shapes

async function myState(sql, user) {
  const c = cfg();
  const [kyc] = await sql`select status, review_note from farm.kyc_profiles where employee_id = ${user.id}`;
  const session = user.role === "CASHIER" || user.role === "MANAGER" ? await openSession(sql, user.id) : undefined;
  return {
    user: { id: user.id, username: user.username, name: displayName(user), role: user.role },
    kyc: { status: kyc?.status ?? "NOT_SUBMITTED", note: kyc?.review_note ?? "" },
    location_consent: false,
    clocked_in: !!session,
    clock_in_at: iso(session?.clock_in_at),
    policy: {
      require_kyc: false,
      require_location: false,
      workplace_configured: false,
      workplace: null,
      ping_interval_seconds: c.locationPingIntervalSeconds,
      max_batch: c.locationMaxBatch,
      receiving_number: await getReceivingNumber(sql),
    },
  };
}

const positionJson = (p) =>
  p ? { latitude: String(p.latitude), longitude: String(p.longitude), accuracy_m: p.accuracy_m, at: iso(p.received_at) } : null;

async function staffRow(sql, e) {
  const s = await staffStatus(sql, e);
  return {
    id: e.id, username: e.username, name: displayName(e), role: e.role,
    kyc_status: s.kycStatus, location_consent: s.consent, state: s.state,
    on_shift: !!s.session, clock_in_at: iso(s.session?.clock_in_at),
    last_event_at: iso(s.last?.received_at), last_position: positionJson(s.lastPosition),
  };
}

// ---------------------------------------------------------------- helpers reused by routes

async function visibleCashier(sql, user, id) {
  const isCeo = isCeoLike(user.role);
  const [row] = await sql`select * from farm.employees where id = ${id} and role = 'CASHIER' and (${isCeo} or reports_to = ${user.id})`;
  if (!row) throw new NotFound();
  return row;
}

async function visibleMonitored(sql, user, id) {
  const isCeo = isCeoLike(user.role);
  const [row] = await sql`select * from farm.employees
    where id = ${id} and (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${user.id})`;
  if (!row) throw new NotFound();
  return row;
}

async function ownSale(sql, user, id) {
  const [sale] = await sql`select id, cashier_id from farm.sales where id = ${id}`;
  if (!sale || sale.cashier_id !== user.id) throw new NotFound();
  await sales.expireStalePayments(sql, id);
  return id;
}

async function supervisedEmployee(sql, user, id) {
  const [target] = await sql`select * from farm.employees where id = ${id}`;
  if (!target || !canSupervise(user, target)) throw new NotFound();
  return target;
}

const USERNAME_RE = /^[A-Za-z0-9._@+-]{3,150}$/;
function checkNewPassword(password, username) {
  if (password.length < 10) throw new BadRequest("The password must be at least 10 characters.");
  if (password.length > 200) throw new BadRequest("The password is too long.");
  if (password.toLowerCase() === username.toLowerCase()) throw new BadRequest("The password cannot be the same as the username.");
}

async function lockedOut(sql, username) {
  const c = cfg();
  const [row] = await sql`
    select count(*) as n from farm.audit_events
    where action = 'auth.login_failed' and json_unquote(json_extract(detail, '$.username')) = ${username}
      and created_at >= now() - interval ${c.apiLoginLockoutMinutes} minute`;
  return Number(row.n) >= c.apiLoginMaxFailures;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
function readImage(file, field, errors) {
  if (!file || file.size === 0) {
    errors[field] = ["This field is required."];
    return null;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    errors[field] = ["Image must be 5 MB or smaller."];
    return null;
  }
  const b = file.buffer;
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (!jpeg && !png) {
    errors[field] = ["Upload a JPEG or PNG photo."];
    return null;
  }
  return { bytes: new Uint8Array(b), contentType: png ? "image/png" : "image/jpeg" };
}

// ---------------------------------------------------------------- the app

export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  // The webhook needs the raw body for the signature, so it is registered before the JSON parser.
  app.post("/api/v1/webhooks/payclaim", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    const status = await processWebhook("POST", req.body ?? Buffer.alloc(0), req.headers);
    res.status(status).end();
  });

  // In-app Android updates. The app reads latest.json and downloads the APK from this public path
  // (the path the app expects, kept from the original backend). Files come from apkDir, which lives
  // outside the deploy directory so redeploys never remove published builds.
  app.use(
    "/storage/v1/object/public/apk",
    express.static(cfg().apkDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith("latest.json")) res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

  // The CI build publishes a new APK here. Guarded by a shared release token, never a user login.
  app.post("/api/v1/app-release/publish", (req, res, next) => {
    const token = String(req.headers["x-release-token"] ?? "");
    if (!cfg().releaseToken || !timingSafeEqual(token, cfg().releaseToken)) return res.status(404).json({ error: "Not found." });
    next();
  }, apkUpload.single("apk"), (req, res) => {
    const cleanup = () => { if (req.file) { try { fs.rmSync(req.file.path, { force: true }); } catch { /* ignore */ } } };
    if (!req.file) return res.status(400).json({ error: "No apk uploaded." });
    const code = Number.parseInt(String(req.body?.version_code ?? ""), 10);
    if (!Number.isInteger(code) || code <= 0) { cleanup(); return res.status(400).json({ error: "version_code must be a positive integer." }); }
    try {
      const buf = fs.readFileSync(req.file.path);
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      const filename = `easthood-farms-${code}.apk`;
      const dir = cfg().apkDir;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, filename), buf);
      const manifest = {
        version_code: code,
        version_name: String(req.body?.version_name ?? `1.0.${code}`),
        apk: filename,
        sha256,
        size: buf.length,
        notes: String(req.body?.notes ?? ""),
      };
      fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify(manifest));
      res.status(201).json({ ok: true, ...manifest });
    } catch (e) {
      console.error("app-release publish failed:", e);
      res.status(500).json({ error: "Could not publish the update." });
    } finally {
      cleanup();
    }
  });

  app.use(express.json({ limit: "1mb" }));

  // A plain setup page for the one-time Developer/Owner account. Served only while SETUP_TOKEN is set.
  app.get("/setup", (_req, res) => {
    if (!cfg().setupToken) {
      res.status(404).type("text/plain").send("Setup is closed.");
      return;
    }
    res.type("html").send(SETUP_PAGE);
  });

  const api = express.Router();

  const ctxOf = (req) => ({ ip: clientIp(req) });

  // Wraps an async handler so thrown RuleErrors become clean JSON errors.
  const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => fail(res, e));
  function fail(res, e) {
    if (e instanceof RuleError) return res.status(e.status).json({ error: e.message, ...e.extra });
    if (e instanceof ProviderError) return res.status(502).json({ error: e.message });
    console.error("Unhandled error:", e);
    res.status(500).json({ error: "Something went wrong on the server. Try again." });
  }

  async function authenticate(req, res, next) {
    try {
      const header = req.headers["authorization"] ?? "";
      if (!header.startsWith("Bearer ")) throw new RuleError("Sign in required.", 401);
      const hash = await sha256Hex(header.slice(7).trim());
      const sql = db();
      const [row] = await sql`
        select t.id as token_id, t.revoked_at, t.expires_at,
               e.id, e.username, e.role, e.full_name, e.branch, e.reports_to, e.is_active
        from farm.api_tokens t join farm.employees e on e.id = t.employee_id
        where t.key_hash = ${hash}`;
      if (!row || row.revoked_at || new Date(row.expires_at) <= new Date() || !row.is_active) {
        throw new RuleError("Session expired. Sign in again.", 401);
      }
      await sql`update farm.api_tokens set last_used_at = now(),
                  expires_at = greatest(expires_at, date_add(now(), interval ${cfg().apiTokenDays} day))
                where id = ${row.token_id}`;
      req.user = { id: row.id, username: row.username, role: row.role, full_name: row.full_name, branch: row.branch, reports_to: row.reports_to, is_active: row.is_active };
      req.tokenId = row.token_id;
      next();
    } catch (e) {
      fail(res, e);
    }
  }

  const need = (roles) => (req, res, next) => {
    if (roles.length > 0 && !roles.includes(req.user.role)) return fail(res, new RuleError("You do not have access to this.", 403));
    next();
  };

  // route(method, path, roles, ...middleware, handler). roles === "public" skips auth.
  function route(method, pattern, roles, ...rest) {
    const handler = rest.pop();
    const mids = rest;
    const wrapped = h(handler);
    const chain = roles === "public" ? [...mids, wrapped] : [authenticate, need(roles), ...mids, wrapped];
    api[method](pattern, ...chain);
  }

  // ---------------------------------------------------------------- auth
  route("post", "/auth/login", "public", async (req, res) => {
    const sql = db();
    const ctx = ctxOf(req);
    const b = req.body ?? {};
    const username = String(b.username ?? "").slice(0, 150).trim().toLowerCase();
    const password = String(b.password ?? "");
    const role = String(b.role ?? "");
    if (await lockedOut(sql, username)) return res.status(429).json({ error: "Too many failed attempts. Try again later or ask your manager." });
    const [user] = await sql`select * from farm.employees where lower(username) = ${username}`;
    const passwordOk = await verifyPassword(password, user ? user.password_hash : await dummyHash());
    // The owner (DEVELOPER) signs in through the CEO option, so staff never see a "Developer" choice.
    const roleOk = !!user && (user.role === role || (user.role === "DEVELOPER" && role === "CEO"));
    if (!user || !passwordOk || !user.is_active || !roleOk) {
      await audit(sql, null, "auth.login_failed", { detail: { username, role }, ctx });
      return res.status(401).json({ error: "Those details do not match an active account for that role." });
    }
    const key = randomToken(32);
    const days = cfg().apiTokenDays;
    const device = String(b.device_name ?? "").slice(0, 80);
    const expiresAt = await sql.begin(async (q) => {
      const [current] = await q`select password_hash, role, is_active from farm.employees where id = ${user.id} for update`;
      if (!current || !current.is_active || current.password_hash !== user.password_hash || current.role !== user.role) throw new RuleError("Account changed. Sign in again.", 401);
      await q`update farm.api_tokens set revoked_at = now() where employee_id = ${user.id} and revoked_at is null`;
      const [token] = await q`
        insert into farm.api_tokens (employee_id, key_hash, device_name, expires_at)
        values (${user.id}, ${await sha256Hex(key)}, ${device}, date_add(now(), interval ${days} day))
        returning id, expires_at`;
      await audit(q, user.id, "auth.api_login", { targetType: "ApiToken", targetId: token.id, detail: { device }, ctx });
      return token.expires_at;
    });
    res.json({ token: key, expires_at: iso(expiresAt), user: { id: user.id, username: user.username, name: displayName(user), role: user.role } });
  });

  route("post", "/auth/logout", ANY, async (req, res) => {
    const sql = db();
    await sql`update farm.api_tokens set revoked_at = now() where id = ${req.tokenId}`;
    await audit(sql, req.user.id, "auth.api_logout", { ctx: ctxOf(req) });
    res.json({ ok: true });
  });

  route("get", "/me", ANY, async (req, res) => res.json(await myState(db(), req.user)));

  // ---------------------------------------------------------------- cashier: KYC, consent, shift
  route("post", "/kyc", CASHIER, receiveKycPhotos, async (req, res) => {
    const sql = db();
    const errors = {};
    const form = req.body ?? {};
    const text = (name, max) => {
      const v = String(form[name] ?? "").trim();
      if (!v) errors[name] = ["This field is required."];
      else if (v.length > max) errors[name] = [`Ensure this value has at most ${max} characters.`];
      return v;
    };
    const legal_name = text("legal_name", 150);
    const residential_address = text("residential_address", 255);
    const emergency_contact_name = text("emergency_contact_name", 150);
    const emergency_contact_phone = text("emergency_contact_phone", 20);
    const id_number = text("id_number", 40);
    const id_type = String(form.id_type ?? "");
    if (!KYC_ID_TYPES.includes(id_type)) errors.id_type = ["Select a valid ID type."];
    const dob = String(form.date_of_birth ?? "").trim();
    const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
    const dobDate = dobMatch ? new Date(`${dob}T00:00:00Z`) : null;
    if (!dobDate || Number.isNaN(dobDate.getTime()) || dobDate.toISOString().slice(0, 10) !== dob) {
      errors.date_of_birth = ["Enter a valid date (YYYY-MM-DD)."];
    } else {
      const years = (Date.now() - dobDate.getTime()) / (365.25 * 86_400_000);
      if (years < 18 || years > 80) errors.date_of_birth = ["Enter a valid date of birth (18 or older)."];
    }
    const idFront = readImage(req.files?.id_front?.[0], "id_front", errors);
    const selfie = readImage(req.files?.selfie?.[0], "selfie", errors);
    if (Object.keys(errors).length > 0 || !idFront || !selfie) return res.status(400).json({ error: "Please fix the highlighted details.", fields: errors });
    await submitKyc(sql, storage(), req.user, {
      legal_name, date_of_birth: dob, residential_address, emergency_contact_name, emergency_contact_phone, id_type, id_number,
    }, idFront, selfie, ctxOf(req));
    res.json(await myState(sql, req.user));
  });

  route("post", "/location/consent", SHIFT_ROLES, async (req, res) => {
    const sql = db();
    await setLocationConsent(sql, req.user, req.body?.granted === true, ctxOf(req));
    res.json(await myState(sql, req.user));
  });

  route("post", "/shift/clock-in", SHIFT_ROLES, async (req, res) => {
    const sql = db();
    await clockIn(sql, req.user, req.body?.latitude, req.body?.longitude, ctxOf(req), req.body ?? {});
    res.json(await myState(sql, req.user));
  });

  route("post", "/shift/clock-out", SHIFT_ROLES, async (req, res) => {
    const sql = db();
    await clockOut(sql, req.user, req.body?.latitude, req.body?.longitude, ctxOf(req));
    res.json(await myState(sql, req.user));
  });

  route("post", "/location/points", SHIFT_ROLES, async (req, res) => {
    const sql = db();
    const max = cfg().locationMaxBatch;
    const points = req.body?.points;
    if (!Array.isArray(points) || points.length === 0) return res.status(400).json({ error: "Send a non-empty list called points." });
    if (points.length > max) return res.status(400).json({ error: `At most ${max} points per upload.` });
    res.json({ accepted: 0, rejected: points.length });
  });

  // ---------------------------------------------------------------- cashier: sales
  route("get", "/sales", CASHIER, async (req, res) => {
    const sql = db();
    const session = await openSession(sql, req.user.id);
    if (!session) return res.json({ sales: [] });
    const ids = await sql`select id from farm.sales where work_session_id = ${session.id} order by created_at desc, id desc limit 50`;
    res.json({ sales: await Promise.all(ids.map((r) => sales.saleJson(sql, r.id))) });
  });

  route("post", "/sales", CASHIER, async (req, res) => {
    const sql = db();
    const b = req.body ?? {};
    if (!Array.isArray(b.items)) return res.status(400).json({ error: "items must be a list." });
    const id = await sales.createSale(sql, req.user, b.items.filter((i) => !!i && typeof i === "object" && !Array.isArray(i)),
      String(b.customer_name ?? ""), String(b.customer_phone ?? ""), ctxOf(req), b.credit === true);
    res.status(201).json(await sales.saleJson(sql, id));
  });

  route("get", "/sales/:id", CASHIER, async (req, res) => {
    const sql = db();
    const id = await ownSale(sql, req.user, Number(req.params.id));
    res.json(await sales.saleJson(sql, id));
  });

  const saleAction = (fn) => async (req, res) => {
    const sql = db();
    const id = await ownSale(sql, req.user, Number(req.params.id));
    await fn(sql, id, req);
    res.json(await sales.saleJson(sql, id));
  };
  route("post", "/sales/:id/pay/cash", CASHIER, saleAction((sql, id, req) => sales.recordCashPayment(sql, id, req.user, req.body?.tendered, ctxOf(req))));
  route("post", "/sales/:id/pay/momo-code", CASHIER, saleAction((sql, id, req) => sales.startMomoReference(sql, id, req.user, ctxOf(req))));
  route("post", "/sales/:id/pay/momo-claim", CASHIER, saleAction((sql, id, req) => sales.claimMomoByTransactionId(sql, id, req.user, String(req.body?.transaction_id ?? ""), ctxOf(req))));
  route("post", "/sales/:id/momo/cancel", CASHIER, saleAction((sql, id, req) => sales.cancelPendingMomo(sql, id, req.user, ctxOf(req))));
  route("post", "/sales/:id/momo/recheck", CASHIER, saleAction((sql, id, req) => sales.recheckMomoCode(sql, id, req.user, ctxOf(req))));
  route("post", "/sales/:id/cancel", CASHIER, saleAction((sql, id, req) => sales.cancelSale(sql, id, req.user, ctxOf(req))));

  // ---------------------------------------------------------------- manager / CEO
  route("get", "/staff", MANAGERS, async (req, res) => {
    const sql = db();
    const isCeo = isCeoLike(req.user.role);
    const cashiers = await sql`select * from farm.employees
      where (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${req.user.id})
      order by (role = 'MANAGER') desc, full_name, username`;
    res.json({ staff: await Promise.all(cashiers.map((c) => staffRow(sql, c))) });
  });

  // One round-trip for the home screen: gather every section the overview needs at once, so the app
  // makes a single request instead of six. Each section degrades on its own (null) if its query fails.
  route("get", "/home", MANAGERS, async (req, res) => {
    const sql = db();
    const isCeo = isCeoLike(req.user.role);
    const day = typeof req.query.date === "string" && req.query.date ? req.query.date : undefined;
    const staffList = async () => {
      const cashiers = await sql`select * from farm.employees
        where (role = 'CASHIER' or (role = 'MANAGER' and ${isCeo})) and (${isCeo} or reports_to = ${req.user.id})
        order by (role = 'MANAGER') desc, full_name, username`;
      return await Promise.all(cashiers.map((c) => staffRow(sql, c)));
    };
    const r = await Promise.allSettled([
      staffList(), listFlocks(sql), flockDaily(sql, day), listFlockRequests(sql, req.user),
      lowStockAlerts(sql), farmHealthAlerts(sql), farmOperationsAlerts(sql),
    ]);
    const v = (i) => (r[i].status === "fulfilled" ? r[i].value : null);
    res.json({ staff: v(0), flocks: v(1), daily: v(2), requests: v(3), alerts: v(4), vaccines: v(5), operations: v(6) });
  });

  route("get", "/staff/:id", MANAGERS, async (req, res) => {
    const sql = db();
    const employee = await visibleMonitored(sql, req.user, Number(req.params.id));
    const [row, shifts, pings, kycRows] = await Promise.all([
      staffRow(sql, employee),
      sql`select clock_in_at, clock_out_at, clock_in_latitude, clock_in_longitude,
            (select accuracy_m from farm.location_pings p where p.work_session_id = work_sessions.id and p.kind = 'POSITION' order by p.id limit 1) as clock_in_accuracy_m,
            timestampdiff(minute, clock_in_at, coalesce(clock_out_at, now())) as minutes
          from farm.work_sessions where employee_id = ${employee.id} order by clock_in_at desc limit 30`,
      sql`select * from farm.location_pings where employee_id = ${employee.id} order by received_at desc limit 100`,
      sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`,
    ]);
    const kyc = kycRows[0];
    res.json({
      ...row,
      shifts: shifts.map((s) => ({ clock_in_at: iso(s.clock_in_at), clock_out_at: iso(s.clock_out_at), clock_in_latitude: s.clock_in_latitude == null ? null : String(s.clock_in_latitude), clock_in_longitude: s.clock_in_longitude == null ? null : String(s.clock_in_longitude), clock_in_accuracy_m: s.clock_in_accuracy_m, minutes: Number(s.minutes) })),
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
        id_type: kyc.id_type, id_last4: kyc.id_number_last4, submitted_at: iso(kyc.submitted_at), note: kyc.review_note,
      },
    });
  });

  route("post", "/staff/:id/kyc/decision", MANAGERS, async (req, res) => {
    const sql = db();
    const employee = await visibleCashier(sql, req.user, Number(req.params.id));
    const decision = req.body?.decision;
    if (decision !== "approve" && decision !== "reject") throw new BadRequest("Choose approve or reject.");
    const status = await reviewKyc(sql, req.user, employee.id, decision === "approve", String(req.body?.note ?? ""), ctxOf(req));
    res.json({ status });
  });

  route("post", "/staff/:id/kyc/reveal-id", MANAGERS, async (req, res) => {
    const sql = db();
    const employee = await visibleCashier(sql, req.user, Number(req.params.id));
    const [kyc] = await sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`;
    if (!kyc || !kyc.id_number_encrypted) throw new NotFound();
    res.json({ id_number: await revealIdNumber(sql, req.user, kyc, ctxOf(req)) });
  });

  route("get", "/staff/:id/kyc/:which", MANAGERS, async (req, res) => {
    const sql = db();
    const employee = await visibleCashier(sql, req.user, Number(req.params.id));
    const which = req.params.which;
    const [kyc] = await sql`select * from farm.kyc_profiles where employee_id = ${employee.id}`;
    const p = which === "id" ? kyc?.id_front_path : which === "selfie" ? kyc?.selfie_path : "";
    if (!kyc || !p) throw new NotFound();
    const file = await storage().get(p);
    if (!file) throw new NotFound();
    await audit(sql, req.user.id, "kyc.document_viewed", { targetType: "KycProfile", targetId: kyc.id, detail: { which }, ctx: ctxOf(req) });
    res.set("Content-Type", file.contentType).set("Cache-Control", "private, no-store").send(Buffer.from(file.bytes));
  });

  // ---------------------------------------------------------------- staff accounts
  route("post", "/staff", CEO_PLUS, async (req, res) => {
    const sql = db();
    const b = req.body ?? {};
    const username = String(b.username ?? "").trim();
    const password = String(b.password ?? "");
    const role = String(b.role ?? "CASHIER");
    if (!USERNAME_RE.test(username)) throw new BadRequest("Username must be 3 to 150 characters: letters, digits and . _ @ + -");
    checkNewPassword(password, username);
    // A General Manager (CEO) or the Owner (developer) can create any of the three roles, including
    // another General Manager, so the business can run independently.
    const allowed = ["CEO", "MANAGER", "CASHIER"];
    if (!allowed.includes(role)) throw new BadRequest(`Role must be one of: ${allowed.join(", ")}.`);
    let reportsTo = null;
    if (role === "CASHIER") {
      const requested = Number(b.reports_to);
      reportsTo = Number.isInteger(requested) ? requested : -1;
      const [mgr] = await sql`select id from farm.employees where id = ${reportsTo} and role = 'MANAGER' and is_active`;
      if (!mgr) throw new BadRequest("Choose the production manager this cashier reports to.");
    }
    const hash = await hashPassword(password);
    try {
      const [created] = await sql`
        insert into farm.employees (username, password_hash, role, full_name, phone, branch, reports_to)
        values (${username}, ${hash}, ${role}, ${String(b.full_name ?? "").trim().slice(0, 150)},
                ${String(b.phone ?? "").trim().slice(0, 20)}, ${String(b.branch ?? "").trim().slice(0, 80)}, ${reportsTo}) returning id`;
      await audit(sql, req.user.id, "staff.created", { targetType: "FarmEmployee", targetId: created.id, detail: { username, role }, ctx: ctxOf(req) });
      res.status(201).json({ id: created.id, username, role });
    } catch (e) {
      if (isUniqueViolation(e)) throw new RuleError("That username is already taken.");
      throw e;
    }
  });

  route("post", "/staff/:id/reset-password", MANAGERS, async (req, res) => {
    const sql = db();
    const target = await supervisedEmployee(sql, req.user, Number(req.params.id));
    const password = String(req.body?.password ?? "");
    checkNewPassword(password, target.username);
    const hash = await hashPassword(password);
    await sql.begin(async (q) => {
      await q`update farm.employees set password_hash = ${hash} where id = ${target.id}`;
      await q`update farm.api_tokens set revoked_at = now() where employee_id = ${target.id} and revoked_at is null`;
      await audit(q, req.user.id, "staff.password_reset", { targetType: "FarmEmployee", targetId: target.id, ctx: ctxOf(req) });
    });
    res.json({ ok: true });
  });

  // Only a General Manager (CEO) or the Owner can switch someone's role — for example, promoting a
  // production manager to General Manager so they can assign staff themselves.
  route("post", "/staff/:id/role", CEO_PLUS, async (req, res) => {
    const sql = db();
    const id = Number(req.params.id);
    if (id === req.user.id) throw new BadRequest("You cannot change your own role.");
    const [target] = await sql`select id, username, role from farm.employees where id = ${id}`;
    if (!target) throw new NotFound("That person was not found.");
    if (target.role === "DEVELOPER") throw new BadRequest("The owner's role cannot be changed here.");
    const role = String(req.body?.role ?? "");
    const allowed = ["CEO", "MANAGER", "CASHIER"];
    if (!allowed.includes(role)) throw new BadRequest(`Role must be one of: ${allowed.join(", ")}.`);
    if (role === target.role) throw new BadRequest("That person already has this role.");
    if (target.role === "MANAGER" && role !== "MANAGER") {
      const [c] = await sql`select count(*) as n from farm.employees where reports_to = ${id} and role = 'CASHIER' and is_active`;
      if (Number(c.n) > 0) throw new RuleError("Move this manager's cashiers to another manager first, then change the role.");
    }
    let reportsTo = null;
    if (role === "CASHIER") {
      const requested = Number(req.body?.reports_to);
      reportsTo = Number.isInteger(requested) ? requested : -1;
      if (reportsTo === id) throw new BadRequest("A cashier cannot report to themselves.");
      const [mgr] = await sql`select id from farm.employees where id = ${reportsTo} and role = 'MANAGER' and is_active`;
      if (!mgr) throw new BadRequest("Choose the production manager this cashier will report to.");
    }
    await sql.begin(async (q) => {
      await q`update farm.employees set role = ${role}, reports_to = ${reportsTo} where id = ${id}`;
      await q`update farm.api_tokens set revoked_at = now() where employee_id = ${id} and revoked_at is null`;
      await audit(q, req.user.id, "staff.role_changed", { targetType: "FarmEmployee", targetId: id, detail: { from: target.role, to: role }, ctx: ctxOf(req) });
    });
    res.json({ ok: true, role });
  });

  route("post", "/staff/:id/active", MANAGERS, async (req, res) => {
    const sql = db();
    const target = await supervisedEmployee(sql, req.user, Number(req.params.id));
    const active = req.body?.active === true;
    await sql.begin(async (q) => {
      await q`update farm.employees set is_active = ${active} where id = ${target.id}`;
      if (!active) await q`update farm.api_tokens set revoked_at = now() where employee_id = ${target.id} and revoked_at is null`;
      await audit(q, req.user.id, active ? "staff.activated" : "staff.suspended", { targetType: "FarmEmployee", targetId: target.id, ctx: ctxOf(req) });
    });
    res.json({ ok: true, active });
  });

  route("get", "/team", MANAGERS, async (req, res) => {
    const sql = db();
    const isCeo = isCeoLike(req.user.role);
    const rows = await sql`select id, username, full_name, role, branch, is_active, reports_to
      from farm.employees where id <> ${req.user.id} and role <> 'DEVELOPER' and (${isCeo} or reports_to = ${req.user.id})
      order by case role when 'CEO' then 0 when 'MANAGER' then 1 else 2 end, full_name, username`;
    res.json({ team: rows.map((r) => ({ id: r.id, username: r.username, name: displayName(r), role: r.role, branch: r.branch, active: r.is_active, reports_to: r.reports_to })) });
  });

  // ---------------------------------------------------------------- Pay and Claim + email settings (CEO/developer)
  route("get", "/settings/payclaim", CEO_PLUS, async (_req, res) => res.json(await payclaimStatus(db())));
  route("post", "/settings/payclaim", CEO_PLUS, async (req, res) => {
    await savePayclaimSettings(db(), req.user.id, req.body ?? {}, ctxOf(req));
    res.json(await payclaimStatus(db()));
  });
  route("post", "/settings/payclaim/test", CEO_PLUS, async (_req, res) => res.json(await checkConnection()));

  route("get", "/settings/email", CEO_PLUS, async (_req, res) => res.json(await emailStatus(db())));
  route("post", "/settings/email", CEO_PLUS, async (req, res) => {
    await saveEmailSettings(db(), req.user.id, req.body ?? {}, ctxOf(req));
    res.json(await emailStatus(db()));
  });
  route("get", "/settings/credit", CEO_PLUS, async (_req, res) => res.json(await creditStatus(db())));
  route("post", "/settings/credit", CEO_PLUS, async (req, res) => {
    await saveCreditSettings(db(), req.user.id, req.body ?? {}, ctxOf(req));
    res.json(await creditStatus(db()));
  });
  route("get", "/settings/flock-prices", MANAGERS, async (_req, res) => res.json(await flockPricesStatus(db())));
  route("post", "/settings/flock-prices", CEO_PLUS, async (req, res) => {
    await saveFlockPrices(db(), req.user.id, req.body ?? {}, ctxOf(req));
    res.json(await flockPricesStatus(db()));
  });
  route("post", "/settings/email/test", CEO_PLUS, async (_req, res) => {
    const sql = db();
    const { ceoEmail } = await getEmailSettings(sql);
    if (!ceoEmail) return res.json({ ok: false, message: "Save your email address first." });
    try {
      await sendEmail(sql, ceoEmail, "Eastward Farms test email", "This is a test. Email from Eastward Farms is working.");
    } catch (e) {
      if (e instanceof ProviderError) return res.json({ ok: false, message: e.message });
      throw e;
    }
    res.json({ ok: true, message: `Test email sent to ${ceoEmail}. Check your inbox and spam folder.` });
  });

  // ---------------------------------------------------------------- forgotten passwords
  const FORGOT_REPLY = "Request received. If that account exists, the CEO will see it. Once approved, you will be given a code.";
  route("post", "/auth/forgot", "public", async (req, res) => {
    const sql = db();
    const b = req.body ?? {};
    const username = String(b.username ?? "").slice(0, 150);
    const role = String(b.role ?? "");
    await requestReset(sql, username, role, ctxOf(req));
    const message = (role === "CEO" || role === "DEVELOPER")
      ? "If a recovery email is saved, a code has been sent to it. It works for 30 minutes."
      : FORGOT_REPLY;
    res.json({ ok: true, message });
  });

  route("post", "/auth/reset", "public", async (req, res) => {
    const sql = db();
    const b = req.body ?? {};
    const username = String(b.username ?? "").slice(0, 150).trim();
    const password = String(b.password ?? "");
    checkNewPassword(password, username);
    await completeReset(sql, username, String(b.code ?? ""), password, ctxOf(req));
    res.json({ ok: true, message: "Password changed. Sign in with the new password." });
  });

  route("get", "/resets", CEO_PLUS, async (_req, res) => {
    const rows = await pendingResets(db());
    res.json({ requests: rows.map((r) => ({ id: r.id, username: r.username, name: displayName(r), role: r.role, requested_at: iso(r.created_at) })) });
  });
  route("post", "/resets/:id/approve", CEO_PLUS, async (req, res) => {
    await approveReset(db(), req.user, Number(req.params.id), ctxOf(req));
    res.json({ ok: true, message: "Approved. The code was emailed to you. Give it to the person." });
  });
  route("post", "/resets/:id/set-password", CEO_PLUS, async (req, res) => {
    const sql = db();
    const password = String(req.body?.password ?? "");
    const username = await resetRequestUsername(sql, Number(req.params.id));
    checkNewPassword(password, username);
    await setPasswordForRequest(sql, req.user, Number(req.params.id), password, ctxOf(req));
    res.json({ ok: true, message: "Password set. Tell the person the new password. They are signed out of other devices." });
  });
  route("post", "/resets/:id/deny", CEO_PLUS, async (req, res) => {
    await denyReset(db(), req.user, Number(req.params.id), ctxOf(req));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- products and stock
  route("get", "/products", ANY, async (req, res) => res.json({ products: await listProducts(db(), req.user.role === "CASHIER") }));
  route("get", "/stock/alerts", MANAGERS, async (_req, res) => res.json({ alerts: await lowStockAlerts(db()) }));
  route("post", "/products", CEO_PLUS, async (req, res) => res.status(201).json({ id: await createProduct(db(), req.user, req.body ?? {}, ctxOf(req)) }));
  route("post", "/products/:id", CEO_PLUS, async (req, res) => {
    await updateProduct(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req));
    res.json({ ok: true });
  });
  route("get", "/stock/requests", MANAGERS, async (req, res) => res.json({ requests: await listRequests(db(), req.user) }));
  // Only the CEO records stock by hand now. The production manager's eggs reach stock through the daily
  // flock record once the CEO approves it (lib/stock.js eggsIntoStock), so the eggs are typed once.
  route("post", "/stock/requests", CEO_PLUS, async (req, res) => {
    const id = await submitRequest(db(), req.user, req.body ?? {}, ctxOf(req));
    res.status(201).json({ id, message: isCeoLike(req.user.role) ? "Stock recorded." : "Sent to the CEO. It cannot be sold until the CEO approves it." });
  });
  route("post", "/stock/requests/:id/approve", CEO_PLUS, async (req, res) => {
    await approveRequest(db(), req.user, Number(req.params.id), req.body?.quantity, ctxOf(req));
    res.json({ ok: true });
  });
  route("post", "/stock/requests/:id/withdraw", MANAGERS, async (req, res) => {
    await rejectRequest(db(), req.user, Number(req.params.id), String(req.body?.note ?? ""), ctxOf(req), true);
    res.json({ ok: true });
  });
  route("post", "/stock/requests/:id/reject", CEO_PLUS, async (req, res) => {
    await rejectRequest(db(), req.user, Number(req.params.id), String(req.body?.note ?? ""), ctxOf(req));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- flocks
  route("get", "/flocks", MANAGERS, async (_req, res) => res.json({ flocks: await listFlocks(db()) }));
  route("post", "/flocks", CEO_PLUS, async (req, res) => res.status(201).json({ id: await createFlock(db(), req.user, req.body ?? {}, ctxOf(req)) }));
  route("get", "/flocks/daily", MANAGERS, async (req, res) => res.json({ flocks: await flockDaily(db(), req.query.date) }));
  route("post", "/flocks/record", MANAGERS, async (req, res) => {
    const n = await submitFlockRecord(db(), req.user, req.body ?? {}, ctxOf(req));
    res.status(201).json({ count: n, message: isCeoLike(req.user.role) ? "Flock record saved." : `Flock record sent to the CEO (${n} ${n === 1 ? "flock" : "flocks"}). It counts once the CEO approves it.` });
  });
  route("get", "/flocks/requests", MANAGERS, async (req, res) => res.json({ requests: await listFlockRequests(db(), req.user) }));
  route("post", "/flocks/requests/:id/approve", CEO_PLUS, async (req, res) => {
    const body = req.body ?? {};
    if (Object.hasOwn(body, "correction_reason")) {
      const stock = await correctFlockRequest(db(), req.user, Number(req.params.id), body, ctxOf(req));
      res.json({ ok: true, stock, message: stock.unchanged ? "No counts changed." : "Approved daily record corrected. Bird balances and saleable stock updated." });
      return;
    }
    const stock = await approveFlockRequest(db(), req.user, Number(req.params.id), body, ctxOf(req));
    res.json({ ok: true, stock, message: eggStockMessage(stock) });
  });
  route("post", "/flocks/requests/:id/withdraw", MANAGERS, async (req, res) => {
    await rejectFlockRequest(db(), req.user, Number(req.params.id), String(req.body?.note ?? ""), ctxOf(req), true);
    res.json({ ok: true });
  });
  route("post", "/flocks/requests/:id/reject", CEO_PLUS, async (req, res) => {
    await rejectFlockRequest(db(), req.user, Number(req.params.id), String(req.body?.note ?? ""), ctxOf(req));
    res.json({ ok: true });
  });
  route("get", "/flocks/alerts", MANAGERS, async (_req,res) => res.json({ vaccines: await farmHealthAlerts(db()), operations: await farmOperationsAlerts(db()) }));
  route("get", "/flocks/:id/insights", MANAGERS, async (req,res) => res.json(await flockInsights(db(),Number(req.params.id))));
  route("post", "/flocks/:id/operations", MANAGERS, async (req,res) => res.status(201).json({ id: await recordOperation(db(),req.user,Number(req.params.id),req.body ?? {},ctxOf(req)) }));
  route("post", "/flocks/:id/operations/:entry/resolve", MANAGERS, async (req,res) => {
    await resolveOperation(db(),req.user,Number(req.params.id),Number(req.params.entry),req.body ?? {},ctxOf(req)); res.json({ok:true});
  });
  route("post", "/flocks/:id/targets", CEO_PLUS, async (req,res) => {
    await saveTargets(db(),req.user,Number(req.params.id),req.body ?? {},ctxOf(req)); res.json({ok:true});
  });
  route("get", "/flocks/:id/feed", MANAGERS, async (req, res) => res.json(await flockFeed(db(), Number(req.params.id))));
  route("post", "/flocks/:id/feed", MANAGERS, async (req, res) =>
    res.status(201).json({ id: await recordFeed(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req)) }));
  route("get", "/flocks/:id/environment", MANAGERS, async (req, res) => res.json(await flockEnvironment(db(), Number(req.params.id))));
  route("post", "/flocks/:id/environment", MANAGERS, async (req, res) =>
    res.status(201).json({ id: await recordEnvironment(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req)) }));
  route("get", "/flocks/:id/health", MANAGERS, async (req, res) => res.json(await flockHealth(db(), Number(req.params.id))));
  route("post", "/flocks/:id/health", MANAGERS, async (req, res) =>
    res.status(201).json({ id: await recordHealth(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req)) }));
  route("get", "/flocks/:id/weight", MANAGERS, async (req, res) => res.json(await flockWeight(db(), Number(req.params.id))));
  route("post", "/flocks/:id/weight", MANAGERS, async (req, res) =>
    res.status(201).json({ id: await recordWeight(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req)) }));
  route("get", "/flocks/:id/profit", MANAGERS, async (req, res) => res.json(await flockProfit(db(), Number(req.params.id))));
  route("post", "/flocks/:id", CEO_PLUS, async (req, res) => {
    await updateFlock(db(), req.user, Number(req.params.id), req.body ?? {}, ctxOf(req));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- daily stock record
  route("get", "/stock/daily", MANAGERS, async (req, res) => res.json({ products: await dailyStock(db(), req.query.date) }));
  route("post", "/stock/production", CEO_PLUS, async (req, res) => {
    const n = await submitProduction(db(), req.user, req.body ?? {}, ctxOf(req));
    res.status(201).json({ count: n, message: isCeoLike(req.user.role) ? "Daily record saved." : `Daily record sent to the CEO (${n} ${n === 1 ? "entry" : "entries"}). It cannot be sold until the CEO approves it.` });
  });

  // ---------------------------------------------------------------- credit sales
  route("get", "/credit", CREDIT_PEOPLE, async (req, res) => res.json({ sales: await sales.creditSales(db(), req.user, String(req.query.q ?? "")) }));
  route("get", "/credit/summary", CREDIT_PEOPLE, async (req, res) => res.json(await sales.creditSummary(db(), req.user)));
  route("get", "/credit/:id", CREDIT_PEOPLE, async (req, res) => res.json(await sales.creditSale(db(), req.user, Number(req.params.id))));
  route("post", "/credit/:id/pay/cash", CASHIER, async (req, res) => {
    const sql = db();
    await sales.recordCreditCash(sql, Number(req.params.id), req.user, req.body?.amount, ctxOf(req));
    res.json(await sales.creditSale(sql, req.user, Number(req.params.id)));
  });
  route("post", "/credit/:id/pay/momo-claim", CASHIER, async (req, res) => {
    const sql = db();
    await sales.claimMomoByTransactionId(sql, Number(req.params.id), req.user, String(req.body?.transaction_id ?? ""), ctxOf(req), { credit: true, amount: req.body?.amount });
    res.json(await sales.creditSale(sql, req.user, Number(req.params.id)));
  });

  // ---------------------------------------------------------------- expenses
  route("get", "/expenses/options", MANAGERS, async (_req, res) => res.json(expenseOptions()));
  route("get", "/expenses", MANAGERS, async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = req.query.from || today.slice(0, 8) + "01";
    const to = req.query.to || today;
    res.json({ expenses: await listExpenses(db(), req.user, String(from), String(to)) });
  });
  route("post", "/expenses", MANAGERS, async (req, res) => {
    const id = await recordExpense(db(), req.user, req.body ?? {}, ctxOf(req));
    res.status(201).json({ id, message: "Expense recorded." });
  });
  route("post", "/expenses/:id/void", CEO_PLUS, async (req, res) => {
    await voidExpense(db(), req.user, Number(req.params.id), String(req.body?.reason ?? ""), ctxOf(req));
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- reports (CSV)
  route("get", "/daily-sales", CEO_PLUS, async (req, res) => {
    if (req.query.date != null && typeof req.query.date !== "string") throw new BadRequest("Choose a valid date.");
    res.json(await dailySalesSummary(db(), req.query.date));
  });
  route("get", "/reports/:which", MANAGERS, async (req, res) => {
    const sql = db();
    const which = req.params.which;
    if (!REPORTS.includes(which)) throw new NotFound();
    const range = dateRange(req.query.from ? String(req.query.from) : null, req.query.to ? String(req.query.to) : null);
    const { filename, csv } = await buildReport(sql, which, req.user, range);
    await audit(sql, req.user.id, "report.downloaded", { targetType: "Report", targetId: which, detail: range, ctx: ctxOf(req) });
    res.set("Content-Type", "text/csv; charset=utf-8").set("Cache-Control", "private, no-store")
      .set("Content-Disposition", `attachment; filename="${filename}"`).set("X-Filename", filename).send(csv);
  });

  // ---------------------------------------------------------------- reconciliation
  route("get", "/payments/unmatched", MANAGERS, async (_req, res) => {
    const rows = await db()`select * from farm.unmatched_provider_payments order by resolved, created_at desc limit 200`;
    res.json({
      payments: rows.map((r) => ({
        id: r.id, reason: r.reason, transaction_id: r.transaction_id, network: r.network,
        amount: r.amount === null ? null : String(r.amount), payer_name: r.payer_name,
        reference_code: r.reference_code, created_at: iso(r.created_at), resolved: r.resolved, resolution_note: r.resolution_note,
      })),
    });
  });
  route("post", "/payments/unmatched/:id/resolve", MANAGERS, async (req, res) => {
    const sql = db();
    const note = String(req.body?.note ?? "").trim().slice(0, 300);
    if (!note) throw new BadRequest("Write a short note saying how this was settled.");
    const result = await sql.exec`update farm.unmatched_provider_payments set resolved = true, resolution_note = ${note} where id = ${Number(req.params.id)}`;
    if (!result.affectedRows) throw new NotFound();
    await audit(sql, req.user.id, "payment.unmatched_resolved", { targetType: "UnmatchedProviderPayment", targetId: Number(req.params.id), ctx: ctxOf(req) });
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- "report a bug to the developer"
  route("post", "/support/report", ANY, async (req, res) => {
    const sql = db();
    const message = String(req.body?.message ?? "").trim().slice(0, 1000);
    if (!message) throw new BadRequest("Write what went wrong.");
    await audit(sql, req.user.id, "support.bug_reported", { targetType: "Support", detail: { message, role: req.user.role }, ctx: ctxOf(req) });
    res.json({ ok: true, message: "Thank you. The developer can see your report." });
  });
  route("get", "/support/reports", ["DEVELOPER"], async (_req, res) => {
    const rows = await db()`select a.created_at, a.detail, e.username from farm.audit_events a
      left join farm.employees e on e.id = a.actor_id where a.action = 'support.bug_reported' order by a.created_at desc limit 100`;
    res.json({
      reports: rows.map((r) => {
        const d = typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail;
        return { at: iso(r.created_at), from: r.username, role: d?.role ?? "", message: d?.message ?? "" };
      }),
    });
  });

  // ---------------------------------------------------------------- first-time setup
  async function firstAccount(sql, role, b, ctx, action) {
    const username = String(b.username ?? "").trim();
    const password = String(b.password ?? "");
    if (!USERNAME_RE.test(username)) throw new BadRequest("Username must be 3 to 150 characters.");
    checkNewPassword(password, username);
    const hash = await hashPassword(password);
    return await sql.begin(async (q) => {
      const [existing] = await q`select 1 as x from farm.employees where role = ${role} limit 1 for update`;
      if (existing) throw new RuleError(`A ${role.toLowerCase()} account already exists.`);
      const [created] = await q`insert into farm.employees (username, password_hash, role, full_name)
        values (${username}, ${hash}, ${role}, ${String(b.full_name ?? "").trim().slice(0, 150)}) returning id`;
      await audit(q, created.id, action, { targetType: "FarmEmployee", targetId: created.id, ctx });
      return created.id;
    });
  }

  // The one-time Developer/Owner account, created through the setup link.
  route("post", "/setup/developer", "public", async (req, res) => {
    const expected = cfg().setupToken;
    const given = req.headers["x-setup-token"] ?? "";
    if (!expected || !timingSafeEqual(String(given), expected)) throw new NotFound();
    const sql = db();
    const b = req.body ?? {};
    const username = String(b.username ?? "").trim();
    const password = String(b.password ?? "");
    // If the owner account already exists, the setup code lets the owner set a new password for it
    // (same username), so the owner can recover access without e-mail. Any other username is refused.
    const [existingDev] = await sql`select id, username from farm.employees where role = 'DEVELOPER' limit 1`;
    if (existingDev) {
      if (!USERNAME_RE.test(username)) throw new BadRequest("Username must be 3 to 150 characters: letters, digits and . _ @ + -");
      checkNewPassword(password, username);
      if (existingDev.username.toLowerCase() !== username.toLowerCase()) {
        throw new RuleError(`The owner account already exists, with username "${existingDev.username}". Enter that username here with a new password to reset it, or sign in to the app with it.`);
      }
      const hash = await hashPassword(password);
      await sql.exec`update farm.employees set password_hash = ${hash}, is_active = 1 where id = ${existingDev.id}`;
      await sql.exec`update farm.api_tokens set revoked_at = now() where employee_id = ${existingDev.id} and revoked_at is null`;
      await audit(sql, existingDev.id, "staff.setup_developer_reset", { targetType: "FarmEmployee", targetId: existingDev.id, ctx: ctxOf(req) });
      return res.status(200).json({ id: existingDev.id, username: existingDev.username, role: "DEVELOPER", reset: true });
    }
    const id = await firstAccount(sql, "DEVELOPER", b, ctxOf(req), "staff.setup_developer");
    res.status(201).json({ id, username, role: "DEVELOPER" });
  });

  // The first CEO (also usable without a developer, as in the old backend).
  route("post", "/bootstrap", "public", async (req, res) => {
    const expected = cfg().bootstrapToken;
    const given = req.headers["x-bootstrap-token"] ?? "";
    if (!expected || !timingSafeEqual(String(given), expected)) throw new NotFound();
    const id = await firstAccount(db(), "CEO", req.body ?? {}, ctxOf(req), "staff.bootstrap_ceo");
    res.status(201).json({ id, username: String(req.body?.username ?? "").trim(), role: "CEO" });
  });

  app.use("/api/v1", api);
  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.get("/", (_req, res) => res.json({ service: "Eastward Farms API", ok: true }));
  app.use((req, res) => res.status(404).json({ error: "Not found." }));
  return app;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SETUP_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Eastward Farms setup</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem;color:#17324d}
h1{color:#17324d}label{display:block;font-weight:600;margin:.8rem 0 .2rem}input{width:100%;padding:.6rem;font:inherit;border:1px solid #8493a3;border-radius:8px}
button{margin-top:1.2rem;padding:.7rem 1.4rem;font:inherit;font-weight:600;background:#17324d;color:#fff;border:0;border-radius:8px;cursor:pointer}
.note{background:#e6edf5;border-left:4px solid #17324d;padding:.6rem 1rem;border-radius:6px;margin:1rem 0}</style></head>
<body><h1>Eastward Farms — owner setup</h1>
<p>This creates the one-time <strong>Developer / Owner</strong> account. Keep the setup token and your password safe; the link stops working once setup is turned off.</p>
<form id="f">
<label for="t">Setup token</label><input id="t" autocomplete="off" required>
<label for="u">Owner username</label><input id="u" autocomplete="off" required>
<label for="n">Full name</label><input id="n" autocomplete="off">
<label for="p">Password (10+ characters)</label><input id="p" type="password" autocomplete="new-password" required>
<button type="submit">Create owner account</button>
</form>
<p class="note" id="msg" role="status"></p>
<script>
document.getElementById('f').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = document.getElementById('msg');
  msg.textContent = 'Working...';
  try {
    const r = await fetch('/api/v1/setup/developer/', { method:'POST',
      headers:{ 'Content-Type':'application/json', 'x-setup-token': document.getElementById('t').value },
      body: JSON.stringify({ username: document.getElementById('u').value, full_name: document.getElementById('n').value, password: document.getElementById('p').value }) });
    const data = await r.json().catch(() => ({}));
    msg.textContent = r.ok ? ((data.reset ? 'Owner password reset. ' : 'Owner account created. ') + 'Sign in to the app as the developer, then remove the SETUP_TOKEN secret.') : (data.error || ('Setup failed (code ' + r.status + ').'));
  } catch (e) { msg.textContent = 'Could not reach the server. Try again.'; }
});
</script></body></html>`;

export { __dirname };
