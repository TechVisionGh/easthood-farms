// Test helpers. These run the real handlers against a real PostgreSQL database; only the payment
// provider and photo storage are replaced. Set TEST_DATABASE_URL to a throwaway database.
import postgres from "npm:postgres@3.4.5";
import { handler } from "../functions/api/handler.ts";
import { hashPassword, hmacSha256Hex, sha256Hex } from "../functions/_shared/crypto.ts";
import { type Sql, setDb } from "../functions/_shared/db.ts";
import { MemoryStorage, setStorage } from "../functions/_shared/storage.ts";
import { setFetcher } from "../functions/_shared/payclaim.ts";
import { setEmailFetcher } from "../functions/_shared/email.ts";
import { webhookHandler } from "../functions/_shared/webhook.ts";

export const DB_URL = Deno.env.get("TEST_DATABASE_URL") ?? "postgres://postgres@localhost:5433/ef";
export const WEBHOOK_SECRET = "whsec_test_secret";

// Local PostgreSQL has no Supabase Storage schema. Apply every other migration in order,
 // including newly added feature migrations, rather than silently omitting new tables.
const migrationsDir = new URL("../migrations/", import.meta.url);
const MIGRATIONS = Array.from(Deno.readDirSync(migrationsDir))
  .filter(f => f.isFile && /^\d+_.+\.sql$/.test(f.name) && !f.name.endsWith("_apk_bucket.sql"))
  .map(f => f.name).sort().map(f => new URL(f, migrationsDir).pathname);

Deno.env.set("DATABASE_URL", DB_URL);
Deno.env.set("PAYCLAIM_API_KEY", "pck_live_test");
Deno.env.set("PAYCLAIM_WEBHOOK_SECRET", WEBHOOK_SECRET);
Deno.env.set("PAYCLAIM_RECEIVING_NUMBER", "0240000000");
Deno.env.set("KYC_ENCRYPTION_KEY", btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));

export const sql: Sql = postgres(DB_URL, { prepare: false, max: 8, onnotice: () => {} });
setDb(sql);

export const store = new MemoryStorage();
setStorage(store);

let cachedHash: string | undefined;
export const PASSWORD = "correct horse battery";

export async function resetDatabase(): Promise<void> {
  await sql`drop schema if exists farm cascade`;
  for (const file of MIGRATIONS) await sql.file(file);
  store.files.clear();
  setFetcher(undefined);
  setEmailFetcher(undefined);
  Deno.env.set("PAYCLAIM_API_KEY", "pck_live_test");
  Deno.env.set("PAYCLAIM_WEBHOOK_SECRET", WEBHOOK_SECRET);
  cachedHash ??= await hashPassword(PASSWORD);
}

// ---------------------------------------------------------------- people

export interface Person {
  id: number;
  username: string;
  token: string;
}

let counter = 0;

export async function makePerson(
  role: "CEO" | "MANAGER" | "CASHIER",
  opts: { reportsTo?: number | null; username?: string } = {},
): Promise<Person> {
  const username = opts.username ?? `${role.toLowerCase()}${++counter}`;
  const [row] = await sql`
    insert into farm.employees (username, password_hash, role, full_name, branch, reports_to)
    values (${username}, ${cachedHash!}, ${role}, ${`Test ${username}`}, 'Main', ${opts.reportsTo ?? null})
    returning id`;
  const token = `tok-${username}-${crypto.randomUUID()}`;
  await sql`insert into farm.api_tokens (employee_id, key_hash, expires_at)
            values (${row.id}, ${await sha256Hex(token)}, now() + interval '7 days')`;
  return { id: row.id, username, token };
}

/** A cashier who can sell right now: KYC approved, consent given, clocked in. */
export async function readyCashier(manager?: Person): Promise<{ cashier: Person; manager: Person }> {
  const mgr = manager ?? await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: mgr.id });
  await sql`insert into farm.kyc_profiles (employee_id, status, legal_name, date_of_birth, id_number_last4)
            values (${cashier.id}, 'APPROVED', 'Ama Test', '1995-05-05', '1234')`;
  await sql`insert into farm.location_consents (employee_id, granted, granted_at) values (${cashier.id}, true, now())`;
  await sql`insert into farm.work_sessions (employee_id) values (${cashier.id})`;
  return { cashier, manager: mgr };
}

// ---------------------------------------------------------------- calling the API

export async function api(
  method: string,
  path: string,
  opts: { token?: string; json?: unknown; form?: FormData; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Record<string, any>; res: Response }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  const [route, qs] = path.split("?");
  const res = await handler(new Request(`http://localhost/api/v1/${route}/${qs ? `?${qs}` : ""}`, { method, headers, body }));
  const text = await res.clone().text();
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(text);
  } catch { /* binary or empty */ }
  return { status: res.status, body: parsed, res };
}

// ---------------------------------------------------------------- provider simulation

export interface ProviderCalls {
  paths: string[];
  claims: Record<string, unknown>[];
}

/** Fake Pay and Claim. `claim` decides what POST /claim answers. */
export function fakeProvider(opts: {
  code?: string;
  claim?: (body: Record<string, any>) => { status: number; body: unknown } | "outage";
  cancel?: number;
  reference?: { status: string; payment?: unknown };
} = {}): ProviderCalls {
  const calls: ProviderCalls = { paths: [], claims: [] };
  let n = 0;
  setFetcher((input, init) => {
    const url = String(input);
    const path = new URL(url).pathname.replace(/^.*\/v1/, "");
    calls.paths.push(`${init?.method ?? "GET"} ${path}`);
    const reply = (status: number, data: unknown) =>
      Promise.resolve(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }));
    if (path === "/references" && init?.method === "POST") {
      return reply(201, { code: opts.code ?? `PC${String(++n).padStart(7, "0")}`, status: "open" });
    }
    if (path.endsWith("/cancel")) return reply(opts.cancel ?? 200, {});
    if (path === "/claim") {
      const body = JSON.parse(String(init?.body));
      calls.claims.push(body);
      const out = opts.claim ? opts.claim(body) : { status: 200, body: { claimed: false, reason: "not_found" } };
      if (out === "outage") return Promise.reject(new Error("network down"));
      return reply(out.status, out.body);
    }
    if (path.startsWith("/references/") && init?.method === "GET") {
      return reply(200, opts.reference ?? { status: "open" });
    }
    return reply(404, {});
  });
  return calls;
}

// ---------------------------------------------------------------- webhooks

export async function signedWebhook(
  event: Record<string, unknown>,
  opts: { secret?: string; timestamp?: number; tamper?: boolean; omitSignature?: boolean } = {},
): Promise<Response> {
  const body = JSON.stringify(event);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const sig = `sha256=${await hmacSha256Hex(opts.secret ?? WEBHOOK_SECRET, new TextEncoder().encode(`${ts}.${body}`))}`;
  const headers: Record<string, string> = { "X-PayClaim-Timestamp": ts };
  if (!opts.omitSignature) headers["X-PayClaim-Signature"] = sig;
  return await webhookHandler(
    new Request("http://localhost/payclaim-webhook", {
      method: "POST", headers, body: opts.tamper ? body.replace("10", "99") : body,
    }),
  );
}

let deliveryCounter = 0;
export function credited(code: string, o: { id?: string; amount?: number; txn?: string; delivery?: string } = {}) {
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

/** Makes (or reuses) a product with this price and plenty of approved stock, as if the CEO had loaded it. */
export async function stockedProduct(price: string, name = `Eggs at ${price}`, qty = "1000"): Promise<number> {
  const [existing] = await sql`select id from farm.products where name = ${name}`;
  if (existing) return existing.id as number;
  const [created] = await sql`insert into farm.products (name, unit, price) values (${name}, 'tray', ${price}) returning id`;
  await sql`insert into farm.stock_movements (product_id, delta, reason) values (${created.id as number}, ${qty}, 'RECEIVED')`;
  return created.id as number;
}

export async function newSale(token: string, total = "10.00"): Promise<Record<string, any>> {
  const product_id = await stockedProduct(total);
  const r = await api("POST", "sales", { token, json: { items: [{ product_id, quantity: "1" }] } });
  if (r.status !== 201) throw new Error(`could not create sale: ${JSON.stringify(r.body)}`);
  return r.body;
}

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

export function kycForm(over: Record<string, string> = {}, files = true): FormData {
  const f = new FormData();
  const fields: Record<string, string> = {
    legal_name: "Ama Mensah", date_of_birth: "1995-04-12", residential_address: "12 Farm Road, Kumasi",
    emergency_contact_name: "Kojo Mensah", emergency_contact_phone: "0241234567",
    id_type: "Ghana Card", id_number: "GHA-123456789-0", ...over,
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (files) {
    f.set("id_front", new File([JPEG], "id.jpg", { type: "image/jpeg" }));
    f.set("selfie", new File([JPEG], "selfie.jpg", { type: "image/jpeg" }));
  }
  return f;
}
