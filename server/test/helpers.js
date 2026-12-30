// Test harness. Boots the real Express app once, in process, against a throwaway MySQL database, and
// drives it over HTTP exactly as the apps do. Only the payment provider, email and photo storage are
// replaced. Set TEST_DATABASE_URL (or DB_* vars) to a database you do not mind being wiped.
import { createApp } from "../app.js";
import { db, initPool, runSqlFile } from "../db/sql.js";
import { hashPassword, hmacSha256Hex, sha256Hex } from "../lib/crypto.js";
import { MemoryStorage, setStorage } from "../lib/storage.js";
import { setFetcher } from "../lib/payclaim.js";
import { setEmailSink } from "../lib/email.js";
import fs from "node:fs";

export const WEBHOOK_SECRET = "whsec_test_secret";
export const PASSWORD = "correct horse battery";

process.env.PAYCLAIM_API_KEY = "pck_live_test";
process.env.PAYCLAIM_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.PAYCLAIM_RECEIVING_NUMBER = "0240000000";
process.env.PAYCLAIM_BASE_URL = "https://provider.test/v1";
process.env.APP_BASE_URL = "https://api.example.test";
process.env.KYC_ENCRYPTION_KEY ||= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

const host = (() => {
  try {
    const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    return url ? new URL(url.replace(/^mysql:/, "http:")).hostname : (process.env.DB_HOST || "127.0.0.1");
  } catch {
    return process.env.DB_HOST || "127.0.0.1";
  }
})();
if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("Tests wipe the database, so they only run against localhost.");

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
initPool();
const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

export const emails = [];
setStorage(new MemoryStorage());
setEmailSink((m) => { emails.push(m); });

const schema = fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");

export async function resetDatabase() {
  await runSqlFile(schema); // drop + recreate the farm tables for a clean slate
  emails.length = 0;
  setStorage(new MemoryStorage());
  setFetcher(undefined);
  setEmailSink((m) => { emails.push(m); });
  process.env.PAYCLAIM_API_KEY = "pck_live_test";
  process.env.PAYCLAIM_WEBHOOK_SECRET = WEBHOOK_SECRET;
}

export function closeServer() {
  server.close();
}

// ---------------------------------------------------------------- people

let counter = 0;
let cachedHash;

export async function makePerson(role, opts = {}) {
  cachedHash ??= await hashPassword(PASSWORD);
  const username = opts.username ?? `${role.toLowerCase()}${++counter}`;
  const sql = db();
  const [row] = await sql`insert into farm.employees (username, password_hash, role, full_name, branch, reports_to)
    values (${username}, ${cachedHash}, ${role}, ${`Test ${username}`}, 'Main', ${opts.reportsTo ?? null}) returning id`;
  const token = `tok-${username}-${crypto.randomUUID()}`;
  await sql`insert into farm.api_tokens (employee_id, key_hash, expires_at) values (${row.id}, ${await sha256Hex(token)}, date_add(now(), interval 7 day))`;
  return { id: row.id, username, token };
}

/** A cashier who can sell right now: KYC approved, consent given, clocked in. */
export async function readyCashier(manager) {
  const sql = db();
  const mgr = manager ?? await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: mgr.id });
  await sql`insert into farm.kyc_profiles (employee_id, status, legal_name, date_of_birth, id_number_last4)
            values (${cashier.id}, 'APPROVED', 'Ama Test', '1995-05-05', '1234')`;
  await sql`insert into farm.location_consents (employee_id, granted, granted_at) values (${cashier.id}, 1, now())`;
  await sql`insert into farm.work_sessions (employee_id) values (${cashier.id})`;
  return { cashier, manager: mgr };
}

// ---------------------------------------------------------------- calling the API

export async function api(method, path, opts = {}) {
  const headers = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    body = opts.form;
  }
  const [route, qs] = path.split("?");
  const url = `${base}/api/v1/${route}/${qs ? `?${qs}` : ""}`;
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let parsed = {};
  try { parsed = JSON.parse(text); } catch { /* binary or empty */ }
  return { status: res.status, body: parsed, res, text };
}

// ---------------------------------------------------------------- provider simulation

export function fakeProvider(opts = {}) {
  const calls = { paths: [], claims: [] };
  let n = 0;
  setFetcher((input, init) => {
    const url = String(input);
    const path = new URL(url).pathname.replace(/^.*\/v1/, "");
    calls.paths.push(`${init?.method ?? "GET"} ${path}`);
    const reply = (status, data) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }));
    if (path === "/references" && init?.method === "POST") return reply(201, { code: opts.code ?? `PC${String(++n).padStart(7, "0")}`, status: "open" });
    if (path.endsWith("/cancel")) return reply(opts.cancel ?? 200, {});
    if (path === "/claim") {
      const body = JSON.parse(String(init?.body));
      calls.claims.push(body);
      const out = opts.claim ? opts.claim(body) : { status: 200, body: { claimed: false, reason: "not_found" } };
      if (out === "outage") return Promise.reject(new Error("network down"));
      return reply(out.status, out.body);
    }
    if (path.startsWith("/references/") && init?.method === "GET") return reply(200, opts.reference ?? { status: "open" });
    return reply(404, {});
  });
  return calls;
}

// ---------------------------------------------------------------- webhooks

export async function signedWebhook(event, opts = {}) {
  const body = JSON.stringify(event);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const sig = `sha256=${await hmacSha256Hex(opts.secret ?? WEBHOOK_SECRET, new TextEncoder().encode(`${ts}.${body}`))}`;
  const headers = { "X-PayClaim-Timestamp": ts, "Content-Type": "application/json" };
  if (!opts.omitSignature) headers["X-PayClaim-Signature"] = sig;
  const sent = opts.tamper ? body.replace("10", "99") : body;
  const res = await fetch(`${base}/api/v1/webhooks/payclaim`, { method: "POST", headers, body: sent });
  return res;
}

let deliveryCounter = 0;
export function credited(code, o = {}) {
  const id = o.id ?? `pay-${++deliveryCounter}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    id: o.delivery ?? `evt-${++deliveryCounter}-${crypto.randomUUID().slice(0, 8)}`,
    event: "payment.credited",
    data: {
      id, amount: o.amount ?? 10, currency: "GHS", transaction_id: o.txn ?? `9168${Math.floor(Math.random() * 1e7)}`,
      network: "MTN", payer_name: "Kofi Payer", balance_verified: true, reference: { code },
    },
  };
}

// ---------------------------------------------------------------- sales shortcuts

export async function stockedProduct(price, name = `Eggs at ${price}`, qty = "1000") {
  const sql = db();
  const [existing] = await sql`select id from farm.products where name = ${name}`;
  if (existing) return existing.id;
  const [created] = await sql`insert into farm.products (name, unit, price) values (${name}, 'tray', ${price}) returning id`;
  await sql`insert into farm.stock_movements (product_id, delta, reason) values (${created.id}, ${qty}, 'RECEIVED')`;
  return created.id;
}

export async function newSale(token, total = "10.00") {
  const product_id = await stockedProduct(total);
  const r = await api("POST", "sales", { token, json: { items: [{ product_id, quantity: "1" }] } });
  if (r.status !== 201) throw new Error(`could not create sale: ${JSON.stringify(r.body)}`);
  return r.body;
}

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

export function kycForm(over = {}, files = true) {
  const f = new FormData();
  const fields = {
    legal_name: "Ama Mensah", date_of_birth: "1995-04-12", residential_address: "12 Farm Road, Kumasi",
    emergency_contact_name: "Kojo Mensah", emergency_contact_phone: "0241234567",
    id_type: "Ghana Card", id_number: "GHA-123456789-0", ...over,
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (files) {
    f.set("id_front", new Blob([JPEG], { type: "image/jpeg" }), "id.jpg");
    f.set("selfie", new Blob([JPEG], { type: "image/jpeg" }), "selfie.jpg");
  }
  return f;
}
