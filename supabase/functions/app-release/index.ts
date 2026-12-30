import postgres from "npm:postgres@3.4.5";
// Publishes a new app build for in-app updates. Only the build server calls this, with a secret token.
// 1. action=sign    -> returns a one-time upload address for easthood-farms-<code>.apk in the public "apk" bucket
// 2. action=publish -> checks the upload landed and writes latest.json, which the app reads
const BASE = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
// The build server proves itself with a long random token. Only its SHA-256 fingerprint is stored (farm.app_settings).
let sql: ReturnType<typeof postgres> | undefined;
async function tokenOk(given: string): Promise<boolean> {
  if (!given) return false;
  sql ??= postgres(Deno.env.get("SUPABASE_DB_URL") ?? "", { prepare: false, max: 1, idle_timeout: 20, connect_timeout: 10 });
  const [row] = await sql`select value from farm.app_settings where key = 'release_token_sha256'`;
  if (!row) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(given));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return same(hex, String(row.value));
}
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!(await tokenOk(req.headers.get("x-release-token") ?? ""))) return json({ error: "Not allowed." }, 401);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "Send JSON." }, 400); }
  const code = Number(body.version_code);
  if (!Number.isInteger(code) || code < 1) return json({ error: "version_code must be a whole number." }, 400);
  const apk = `easthood-farms-${code}.apk`;
  const action = new URL(req.url).searchParams.get("action");
  const auth = { Authorization: `Bearer ${KEY}`, apikey: KEY };

  if (action === "sign") {
    const r = await fetch(`${BASE}/storage/v1/object/upload/sign/apk/${apk}`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "x-upsert": "true" },
      body: "{}",
    });
    const t = await r.text();
    if (!r.ok) return json({ error: `Storage refused (${r.status}): ${t.slice(0, 200)}` }, 502);
    const u = String(JSON.parse(t).url ?? "");
    return json({ upload_url: u.startsWith("http") ? u : `${BASE}/storage/v1${u.startsWith("/") ? "" : "/"}${u}`, path: apk });
  }

  if (action === "publish") {
    const sha = String(body.sha256 ?? "").toLowerCase();
    const size = Number(body.size);
    if (!/^[0-9a-f]{64}$/.test(sha) || !Number.isFinite(size) || size < 1) return json({ error: "sha256 and size are needed." }, 400);
    const head = await fetch(`${BASE}/storage/v1/object/public/apk/${apk}`, { method: "HEAD" });
    const len = Number(head.headers.get("content-length") ?? 0);
    if (!head.ok || len !== size) return json({ error: `The APK is not uploaded correctly (status ${head.status}, size ${len} of ${size}).` }, 409);
    const doc = {
      version_code: code,
      version_name: String(body.version_name ?? `1.0.${code}`).slice(0, 40),
      apk,
      sha256: sha,
      size,
      notes: String(body.notes ?? "").slice(0, 300),
      published_at: new Date().toISOString(),
    };
    const r = await fetch(`${BASE}/storage/v1/object/apk/latest.json`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "x-upsert": "true", "cache-control": "max-age=0" },
      body: JSON.stringify(doc),
    });
    if (!r.ok) return json({ error: `Could not write latest.json (${r.status}).` }, 502);
    await r.body?.cancel();
    return json({ ok: true, ...doc });
  }

  return json({ error: "action must be sign or publish." }, 400);
});
