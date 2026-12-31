import assert from "node:assert/strict";
import { decryptText } from "../functions/_shared/crypto.ts";
import { api, JPEG, kycForm, makePerson, newSale, stockedProduct, PASSWORD, readyCashier, resetDatabase, sql, store } from "./helpers.ts";
import { sha256Hex } from "../functions/_shared/crypto.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

// ---------------------------------------------------------------- sign in

t("login returns a token and role, and only a hash is stored", async () => {
  const p = await makePerson("CASHIER", { username: "ama" });
  const r = await api("POST", "auth/login", { json: { username: "AMA", password: PASSWORD, role: "CASHIER", device_name: "Tecno" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, "CASHIER");
  assert.ok(r.body.token.length >= 40);
  const rows = await sql`select key_hash from farm.api_tokens where key_hash = ${await sha256Hex(r.body.token)}`;
  assert.equal(rows.length, 1);
  const raw = await sql`select 1 from farm.api_tokens where key_hash = ${r.body.token}`;
  assert.equal(raw.length, 0);
  assert.ok(p.id);
});

t("wrong role or wrong password give the same message", async () => {
  await makePerson("CASHIER", { username: "ama" });
  const a = await api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "MANAGER" } });
  const b = await api("POST", "auth/login", { json: { username: "ama", password: "nope-nope-nope", role: "CASHIER" } });
  const c = await api("POST", "auth/login", { json: { username: "ghost", password: PASSWORD, role: "CASHIER" } });
  for (const r of [a, b, c]) assert.equal(r.status, 401);
  assert.equal(a.body.error, b.body.error);
  assert.equal(b.body.error, c.body.error);
});

t("username is locked after repeated failures, even with the right password", async () => {
  await makePerson("CASHIER", { username: "ama" });
  for (let i = 0; i < 5; i++) {
    await api("POST", "auth/login", { json: { username: "ama", password: "wrong-wrong-wrong", role: "CASHIER" } });
  }
  const r = await api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "CASHIER" } });
  assert.equal(r.status, 429);
});

t("a new sign-in revokes the previous device", async () => {
  await makePerson("CASHIER", { username: "ama" });
  const login = () => api("POST", "auth/login", { json: { username: "ama", password: PASSWORD, role: "CASHIER" } });
  const first = (await login()).body.token;
  const second = (await login()).body.token;
  assert.equal((await api("GET", "me", { token: first })).status, 401);
  assert.equal((await api("GET", "me", { token: second })).status, 200);
});

t("requests need a token; expired, logged-out and suspended tokens stop working", async () => {
  assert.equal((await api("GET", "me")).status, 401);
  const p = await makePerson("CASHIER");
  assert.equal((await api("GET", "me", { token: p.token })).status, 200);
  await sql`update farm.api_tokens set expires_at = now() - interval '1 minute' where employee_id = ${p.id}`;
  assert.equal((await api("GET", "me", { token: p.token })).status, 401);

  const q = await makePerson("CASHIER");
  assert.equal((await api("POST", "auth/logout", { token: q.token })).status, 200);
  assert.equal((await api("GET", "me", { token: q.token })).status, 401);

  const s = await makePerson("CASHIER");
  await sql`update farm.employees set is_active = false where id = ${s.id}`;
  assert.equal((await api("GET", "me", { token: s.token })).status, 401);
});

t("roles are enforced on the server", async () => {
  const mgr = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: mgr.id });
  assert.equal((await api("GET", "staff", { token: cashier.token })).status, 403);
  assert.equal((await api("GET", "sales", { token: mgr.token })).status, 403);
  assert.equal((await api("POST", "shift/clock-in", { token: (await makePerson("CEO")).token, json: {} })).status, 403, "the CEO does not clock in");
  assert.equal((await api("GET", "nothing-here", { token: mgr.token })).status, 404);
  assert.equal((await api("DELETE", "me", { token: mgr.token })).status, 405);
});

// ---------------------------------------------------------------- KYC

t("KYC submission goes pending and the ID number is encrypted at rest", async () => {
  const mgr = await makePerson("MANAGER");
  const c = await makePerson("CASHIER", { reportsTo: mgr.id });
  const r = await api("POST", "kyc", { token: c.token, form: kycForm() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.kyc.status, "PENDING");
  const [row] = await sql`select * from farm.kyc_profiles where employee_id = ${c.id}`;
  assert.equal(row.id_number_last4, "89-0");
  assert.ok(!row.id_number_encrypted.includes("123456789"));
  assert.equal(await decryptText(row.id_number_encrypted), "GHA-123456789-0");
  assert.equal(store.files.size, 2);
  // Photos are not reachable by path from the database row alone: they only exist in private storage.
  assert.ok(row.id_front_path.startsWith(`${c.id}/`));
});

t("KYC rejects bad input and non-image files", async () => {
  const c = await makePerson("CASHIER");
  const young = await api("POST", "kyc", { token: c.token, form: kycForm({ date_of_birth: "2015-01-01" }) });
  assert.equal(young.status, 400);
  assert.ok(young.body.fields.date_of_birth);

  const form = kycForm();
  form.set("selfie", new File([new TextEncoder().encode("<html>not an image</html>")], "x.jpg", { type: "image/jpeg" }));
  const fake = await api("POST", "kyc", { token: c.token, form });
  assert.equal(fake.status, 400);
  assert.ok(fake.body.fields.selfie);

  const missing = await api("POST", "kyc", { token: c.token, form: kycForm({}, false) });
  assert.equal(missing.status, 400);
  assert.equal(store.files.size, 0);
});

t("cannot resubmit while pending; rejection needs a reason; then the cashier can resubmit", async () => {
  const mgr = await makePerson("MANAGER");
  const c = await makePerson("CASHIER", { reportsTo: mgr.id });
  await api("POST", "kyc", { token: c.token, form: kycForm() });
  assert.equal((await api("POST", "kyc", { token: c.token, form: kycForm() })).status, 409);

  const noReason = await api("POST", `staff/${c.id}/kyc/decision`, { token: mgr.token, json: { decision: "reject" } });
  assert.equal(noReason.status, 409);
  const rejected = await api("POST", `staff/${c.id}/kyc/decision`, { token: mgr.token, json: { decision: "reject", note: "Photo is blurry" } });
  assert.equal(rejected.body.status, "REJECTED");
  const me = await api("GET", "me", { token: c.token });
  assert.equal(me.body.kyc.note, "Photo is blurry");

  const again = await api("POST", "kyc", { token: c.token, form: kycForm() });
  assert.equal(again.status, 200);
  assert.equal(store.files.size, 2, "old rejected photos are removed");
});

t("assigned manager and CEO can approve; other managers and cashiers cannot", async () => {
  const mgr = await makePerson("MANAGER");
  const other = await makePerson("MANAGER");
  const ceo = await makePerson("CEO");
  const c = await makePerson("CASHIER", { reportsTo: mgr.id });
  const peer = await makePerson("CASHIER", { reportsTo: mgr.id });
  await api("POST", "kyc", { token: c.token, form: kycForm() });

  assert.equal((await api("POST", `staff/${c.id}/kyc/decision`, { token: other.token, json: { decision: "approve" } })).status, 404);
  assert.equal((await api("POST", `staff/${c.id}/kyc/decision`, { token: peer.token, json: { decision: "approve" } })).status, 403);
  assert.equal((await api("POST", `staff/${c.id}/kyc/decision`, { token: c.token, json: { decision: "approve" } })).status, 403);
  assert.equal((await api("POST", `staff/${c.id}/kyc/decision`, { token: ceo.token, json: { decision: "approve" } })).status, 200);
});

t("KYC photos and the full ID number are scoped to supervisors and audited", async () => {
  const mgr = await makePerson("MANAGER");
  const other = await makePerson("MANAGER");
  const c = await makePerson("CASHIER", { reportsTo: mgr.id });
  await api("POST", "kyc", { token: c.token, form: kycForm() });

  const photo = await api("GET", `staff/${c.id}/kyc/id`, { token: mgr.token });
  assert.equal(photo.status, 200);
  assert.equal(photo.res.headers.get("cache-control"), "private, no-store");
  assert.equal(new Uint8Array(await photo.res.arrayBuffer()).length, JPEG.length);
  assert.equal((await api("GET", `staff/${c.id}/kyc/id`, { token: other.token })).status, 404);
  assert.equal((await api("GET", `staff/${c.id}/kyc/id`, { token: c.token })).status, 403);

  const reveal = await api("POST", `staff/${c.id}/kyc/reveal-id`, { token: mgr.token });
  assert.equal(reveal.body.id_number, "GHA-123456789-0");
  const logged = await sql`select action from farm.audit_events where action in ('kyc.document_viewed', 'kyc.id_number_revealed')`;
  assert.equal(logged.length, 2);
});

// ---------------------------------------------------------------- consent, shifts, location

const approve = (id: number) => sql`insert into farm.kyc_profiles (employee_id, status) values (${id}, 'APPROVED')
  on conflict (employee_id) do update set status = 'APPROVED'`;

// Clock-in is strict: the CEO must save the workplace first, and a position must be fresh, precise and inside it.
const setWorkplace = (token: string, latitude: number, longitude: number, radius_m = 100) =>
  api("POST", "settings/workplace", { token, json: { name: "Farm", latitude: String(latitude), longitude: String(longitude), radius_m: String(radius_m) } });
const fix = (latitude: number, longitude: number, accuracy = 10) => ({ latitude, longitude, accuracy, recorded_at_ms: Date.now() });

t("nobody can clock in until the CEO saves the workplace", async () => {
  const ceo = await makePerson("CEO");
  const c = await makePerson("CASHIER");
  await approve(c.id);
  await api("POST", "location/consent", { token: c.token, json: { granted: true } });
  const refused = await api("POST", "shift/clock-in", { token: c.token, json: fix(6.6885, -1.6244) });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error ?? JSON.stringify(refused.body), /CEO sets the workplace/);
  assert.equal((await setWorkplace(ceo.token, 6.6885, -1.6244)).status, 200);
  // 300 metres away is outside a 100 metre workplace.
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: fix(6.6912, -1.6244) })).status, 409);
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: { ...fix(6.6885, -1.6244), mock: true } })).status, 409, "simulated location");
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: fix(6.6885, -1.6244, 80) })).status, 409, "too rough");
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: fix(6.6886, -1.6244) })).status, 200);
});

t("clock-in needs approved KYC, consent and a device position", async () => {
  const c = await makePerson("CASHIER");
  await setWorkplace((await makePerson("CEO")).token, 6.6885, -1.6244);
  const here = fix(6.6885, -1.6244);
  const noKyc = await api("POST", "shift/clock-in", { token: c.token, json: here });
  assert.equal(noKyc.status, 409);
  await approve(c.id);
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: here })).status, 409, "no consent yet");
  await api("POST", "location/consent", { token: c.token, json: { granted: true } });
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: {} })).status, 409, "no position");
  const ok = await api("POST", "shift/clock-in", { token: c.token, json: here });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.clocked_in, true);
  const pings = await sql`select kind from farm.location_pings where employee_id = ${c.id}`;
  assert.equal(pings.length, 1);
  assert.equal((await api("POST", "shift/clock-in", { token: c.token, json: here })).status, 409, "already in");
});

t("points are only accepted with consent and an open shift; bad points are dropped, not retried", async () => {
  const c = await makePerson("CASHIER");
  const point = { latitude: 6.69, longitude: -1.62, accuracy: 12 };
  const before = await api("POST", "location/points", { token: c.token, json: { points: [point] } });
  assert.deepEqual(before.body, { accepted: 0, rejected: 1 });

  const { cashier } = await readyCashier();
  const now = Date.now();
  const r = await api("POST", "location/points", {
    token: cashier.token,
    json: {
      points: [
        { ...point, recorded_at_ms: now - 30 * 60_000 },
        { ...point, recorded_at_ms: now - 49 * 3_600_000 }, // too old
        { ...point, recorded_at_ms: now + 3_600_000 }, // future
        { latitude: 999, longitude: 0 }, // out of range
        { kind: "PERMISSION_DENIED" },
        { kind: "NOPE" },
      ],
    },
  });
  assert.deepEqual(r.body, { accepted: 2, rejected: 4 });
  const [row] = await sql`select recorded_at, received_at from farm.location_pings
                          where employee_id = ${cashier.id} and accuracy_m is not null`;
  const gap = new Date(row.received_at).getTime() - new Date(row.recorded_at).getTime();
  assert.ok(gap > 29 * 60_000 && gap < 31 * 60_000, "device time is kept");

  assert.equal((await api("POST", "location/points", { token: cashier.token, json: { points: [] } })).status, 400);
  const many = Array.from({ length: 101 }, () => point);
  assert.equal((await api("POST", "location/points", { token: cashier.token, json: { points: many } })).status, 400);
});

t("withdrawn consent stops points and blocks clock-in", async () => {
  const { cashier } = await readyCashier();
  await api("POST", "location/consent", { token: cashier.token, json: { granted: false } });
  const r = await api("POST", "location/points", { token: cashier.token, json: { points: [{ latitude: 1, longitude: 1 }] } });
  assert.deepEqual(r.body, { accepted: 0, rejected: 1 });
  assert.equal((await api("POST", "sales", { token: cashier.token, json: { items: [{ product_id: await stockedProduct("5"), quantity: "1" }] } })).status, 409);
});

t("cannot clock out with an open sale", async () => {
  const { cashier } = await readyCashier();
  const sale = await newSale(cashier.token);
  const blocked = await api("POST", "shift/clock-out", { token: cashier.token, json: {} });
  assert.equal(blocked.status, 409);
  await api("POST", `sales/${sale.id}/cancel`, { token: cashier.token });
  const ok = await api("POST", "shift/clock-out", { token: cashier.token, json: { latitude: 6.7, longitude: -1.6 } });
  assert.equal(ok.body.clocked_in, false);
});

t("manager sees only their own cashiers, with state and a permission-denied event", async () => {
  const { cashier, manager } = await readyCashier();
  const { cashier: stranger } = await readyCashier();
  await api("POST", "location/points", { token: cashier.token, json: { points: [{ latitude: 6.69, longitude: -1.62 }] } });

  let list = await api("GET", "staff", { token: manager.token });
  assert.deepEqual(list.body.staff.map((s: any) => s.id), [cashier.id]);
  assert.equal(list.body.staff[0].state, "Location active");

  await api("POST", "location/points", { token: cashier.token, json: { points: [{ kind: "PERMISSION_DENIED" }] } });
  list = await api("GET", "staff", { token: manager.token });
  assert.equal(list.body.staff[0].state, "Location blocked on device");

  await sql`update farm.location_pings set received_at = now() - interval '1 hour' where employee_id = ${cashier.id}`;
  list = await api("GET", "staff", { token: manager.token });
  assert.equal(list.body.staff[0].state, "No recent location");

  const detail = await api("GET", `staff/${cashier.id}`, { token: manager.token });
  assert.equal(detail.status, 200);
  assert.ok(detail.body.events.some((e: any) => e.kind === "PERMISSION_DENIED"));
  assert.equal(detail.body.shifts.length, 1);
  assert.equal((await api("GET", `staff/${stranger.id}`, { token: manager.token })).status, 404);
});

// ---------------------------------------------------------------- staff accounts

t("first CEO can only be created with the bootstrap secret, once", async () => {
  const body = { username: "boss", password: "a-long-enough-password", full_name: "Boss" };
  assert.equal((await api("POST", "bootstrap", { json: body })).status, 404);
  Deno.env.set("BOOTSTRAP_TOKEN", "setup-secret");
  try {
    assert.equal((await api("POST", "bootstrap", { json: body, headers: { "x-bootstrap-token": "wrong" } })).status, 404);
    assert.equal((await api("POST", "bootstrap", { json: body, headers: { "x-bootstrap-token": "setup-secret" } })).status, 201);
    assert.equal((await api("POST", "bootstrap", { json: { ...body, username: "boss2" }, headers: { "x-bootstrap-token": "setup-secret" } })).status, 409);
  } finally {
    Deno.env.delete("BOOTSTRAP_TOKEN");
  }
  const login = await api("POST", "auth/login", { json: { username: "boss", password: body.password, role: "CEO" } });
  assert.equal(login.status, 200);
});

t("only the CEO creates managers and cashiers; managers cannot", async () => {
  const ceo = await makePerson("CEO");
  const mgr = await api("POST", "staff", { token: ceo.token, json: { username: "kwame", password: "long-password-1", role: "MANAGER" } });
  assert.equal(mgr.status, 201);
  const noBoss = await api("POST", "staff", { token: ceo.token, json: { username: "abena", password: "long-password-1", role: "CASHIER" } });
  assert.equal(noBoss.status, 400);
  const ok = await api("POST", "staff", { token: ceo.token, json: { username: "abena", password: "long-password-1", role: "CASHIER", reports_to: mgr.body.id } });
  assert.equal(ok.status, 201);
  assert.equal((await api("POST", "staff", { token: ceo.token, json: { username: "ABENA", password: "long-password-1", role: "MANAGER" } })).status, 409, "usernames are unique ignoring case");
  assert.equal((await api("POST", "staff", { token: ceo.token, json: { username: "short", password: "short", role: "MANAGER" } })).status, 400);

  const login = await api("POST", "auth/login", { json: { username: "kwame", password: "long-password-1", role: "MANAGER" } });
  const asManager = login.body.token;
  const mine = await api("POST", "staff", { token: asManager, json: { username: "yaw", password: "long-password-1", role: "CASHIER" } });
  assert.equal(mine.status, 403, "a manager cannot add a cashier");
  assert.equal((await api("POST", "staff", { token: asManager, json: { username: "boss2", password: "long-password-1", role: "MANAGER" } })).status, 403);
  const [none] = await sql`select count(*)::int as n from farm.employees where username in ('yaw', 'boss2')`;
  assert.equal(none.n, 0);
});

t("reset password and suspend revoke the person's sessions, within scope only", async () => {
  const { cashier, manager } = await readyCashier();
  const other = await makePerson("MANAGER");
  assert.equal((await api("POST", `staff/${cashier.id}/reset-password`, { token: other.token, json: { password: "brand-new-password" } })).status, 404);
  assert.equal((await api("POST", `staff/${cashier.id}/reset-password`, { token: manager.token, json: { password: "brand-new-password" } })).status, 200);
  assert.equal((await api("GET", "me", { token: cashier.token })).status, 401, "old session revoked");
  const login = await api("POST", "auth/login", { json: { username: cashier.username, password: "brand-new-password", role: "CASHIER" } });
  assert.equal(login.status, 200);

  assert.equal((await api("POST", `staff/${cashier.id}/active`, { token: manager.token, json: { active: false } })).status, 200);
  assert.equal((await api("GET", "me", { token: login.body.token })).status, 401);
});

t("managers clock in and out with location, and the CEO monitors them", async () => {
  const ceo = await makePerson("CEO");
  const mgr = await makePerson("MANAGER");
  const other = await makePerson("MANAGER");
  await setWorkplace(ceo.token, 6.69, -1.62);
  const here = fix(6.69, -1.62);
  assert.equal((await api("POST", "shift/clock-in", { token: mgr.token, json: here })).status, 409, "needs location consent first");
  assert.equal((await api("POST", "location/consent", { token: mgr.token, json: { granted: true } })).status, 200);
  assert.equal((await api("POST", "shift/clock-in", { token: mgr.token, json: {} })).status, 409, "needs a device position");
  const on = await api("POST", "shift/clock-in", { token: mgr.token, json: here });
  assert.equal(on.status, 200);
  assert.equal(on.body.clocked_in, true, "no KYC is needed for managers");
  assert.equal((await api("POST", "location/points", { token: mgr.token, json: { points: [{ latitude: 6.7, longitude: -1.6 }] } })).body.accepted, 1);

  const list = await api("GET", "staff", { token: ceo.token });
  const row = list.body.staff.find((r: any) => r.id === mgr.id);
  assert.equal(row.role, "MANAGER");
  assert.equal(row.on_shift, true);
  assert.equal(row.state, "Location active");
  const detail = await api("GET", `staff/${mgr.id}`, { token: ceo.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.shifts.length, 1);
  assert.ok(detail.body.events.length >= 1);

  // A manager cannot see another manager, and managers never appear in a manager's own list.
  assert.equal((await api("GET", `staff/${mgr.id}`, { token: other.token })).status, 404);
  assert.ok(!(await api("GET", "staff", { token: other.token })).body.staff.some((r: any) => r.id === mgr.id));
  // KYC decisions still apply to cashiers only.
  assert.equal((await api("POST", `staff/${mgr.id}/kyc/decision`, { token: ceo.token, json: { decision: "approve" } })).status, 404);

  const off = await api("POST", "shift/clock-out", { token: mgr.token, json: here });
  assert.equal(off.body.clocked_in, false);
  const after = await api("GET", `staff/${mgr.id}`, { token: ceo.token });
  assert.equal(after.body.on_shift, false);
});

Deno.test({name: "role changes revoke previous sessions", sanitizeOps: false, sanitizeResources: false, fn: async () => {
  await resetDatabase();
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  assert.equal((await api("POST", `staff/${manager.id}/role`, {token: ceo.token, json: {role: "CASHIER", reports_to: manager.id}})).status, 400);
  assert.equal((await api("POST", `staff/${manager.id}/role`, {token: ceo.token, json: {role: "CEO"}})).status, 200);
  assert.equal((await api("GET", "me", {token: manager.token})).status, 401);
}});
