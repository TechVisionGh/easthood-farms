// CEO settings: keys saved in the app are encrypted, never returned, used by the provider client
// and the webhook, and only the CEO can touch them.
import assert from "node:assert/strict";
import { api, credited, makePerson, newSale, readyCashier, resetDatabase, sql, WEBHOOK_SECRET } from "./helpers.ts";
import { handler } from "../functions/api/handler.ts";
import { hmacSha256Hex } from "../functions/_shared/crypto.ts";
import { setFetcher } from "../functions/_shared/payclaim.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

const NEW_KEY = "pck_live_AppSavedKey1234567890";
const NEW_SECRET = "whsec_AppSavedSecret1234567890";

async function postWebhook(event: Record<string, unknown>, secret: string): Promise<Response> {
  const body = JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `sha256=${await hmacSha256Hex(secret, new TextEncoder().encode(`${ts}.${body}`))}`;
  return await handler(new Request("http://localhost/functions/v1/api/v1/webhooks/payclaim", {
    method: "POST", headers: { "X-PayClaim-Timestamp": ts, "X-PayClaim-Signature": sig }, body,
  }));
}

t("only the CEO can read or change Pay and Claim settings", async () => {
  const ceo = await makePerson("CEO");
  const { cashier, manager } = await readyCashier();
  for (const who of [cashier, manager]) {
    assert.equal((await api("GET", "settings/payclaim", { token: who.token })).status, 403);
    assert.equal((await api("POST", "settings/payclaim", { token: who.token, json: { api_key: NEW_KEY } })).status, 403);
    assert.equal((await api("POST", "settings/payclaim/test", { token: who.token })).status, 403);
  }
  assert.equal((await api("GET", "settings/payclaim", { token: ceo.token })).status, 200);
  assert.equal((await api("GET", "settings/payclaim")).status, 401);
});

t("saved secrets are encrypted at rest and never returned", async () => {
  const ceo = await makePerson("CEO");
  const r = await api("POST", "settings/payclaim", {
    token: ceo.token,
    json: { api_key: NEW_KEY, webhook_secret: NEW_SECRET, receiving_number: "024 000 1111" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.api_key.set, true);
  assert.equal(r.body.api_key.source, "app");
  assert.equal(r.body.api_key.hint, "ends in 7890");
  assert.equal(r.body.receiving_number, "0240001111");
  assert.match(r.body.webhook_url, /\/functions\/v1\/api\/v1\/webhooks\/payclaim$|^$/);
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes(NEW_KEY) && !text.includes(NEW_SECRET));
  const rows = await sql`select key, value from farm.app_settings`;
  for (const row of rows) {
    if (row.key.endsWith("api_key") || row.key.endsWith("webhook_secret")) assert.match(row.value, /^v1\./);
  }
  const [audit] = await sql`select detail from farm.audit_events where action = 'settings.payclaim_updated'`;
  assert.ok(!JSON.stringify(audit.detail).includes(NEW_KEY));
  const again = await api("GET", "settings/payclaim", { token: ceo.token });
  assert.ok(!JSON.stringify(again.body).includes(NEW_KEY));
});

t("bad input is refused and nothing is saved", async () => {
  const ceo = await makePerson("CEO");
  const bad = async (json: Record<string, unknown>) =>
    assert.equal((await api("POST", "settings/payclaim", { token: ceo.token, json })).status, 400);
  await bad({});
  await bad({ api_key: "short" });
  await bad({ api_key: "pck_live_has a space inside" });
  await bad({ webhook_secret: "x" });
  await bad({ receiving_number: "abc" });
  await bad({ base_url: "http://insecure.example" });
  assert.equal((await sql`select 1 from farm.app_settings`).length, 0);
});

t("a key saved in the app is used for provider calls and beats the server secret", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  const seen: string[] = [];
  setFetcher((_url, init) => {
    seen.push(String((init?.headers as Record<string, string>).Authorization));
    return Promise.resolve(new Response(JSON.stringify({ code: "PC0000001", status: "open" }), { status: 201 }));
  });
  const sale = { body: await newSale(cashier.token, "10.00") };
  await api("POST", `sales/${sale.body.id}/pay/momo-code`, { token: cashier.token });
  assert.equal(seen[0], "Bearer pck_live_test"); // server secret until the CEO saves one
  await api("POST", "settings/payclaim", { token: ceo.token, json: { api_key: NEW_KEY } });
  await api("POST", `sales/${sale.body.id}/momo/cancel`, { token: cashier.token });
  assert.equal(seen.at(-1), `Bearer ${NEW_KEY}`);
});

t("the cashier sees the receiving number the CEO saved", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  assert.equal((await api("GET", "me", { token: cashier.token })).body.policy.receiving_number, "0240000000");
  await api("POST", "settings/payclaim", { token: ceo.token, json: { receiving_number: "0551234567" } });
  assert.equal((await api("GET", "me", { token: cashier.token })).body.policy.receiving_number, "0551234567");
});

t("the webhook inside the api accepts the app-saved secret and refuses the old one", async () => {
  const ceo = await makePerson("CEO");
  const ping = { id: "evt-ping-1", event: "ping", data: {} };
  assert.equal((await postWebhook(ping, WEBHOOK_SECRET)).status, 200); // server secret before any save
  await api("POST", "settings/payclaim", { token: ceo.token, json: { webhook_secret: NEW_SECRET } });
  assert.equal((await postWebhook({ ...ping, id: "evt-ping-2" }, NEW_SECRET)).status, 200);
  assert.equal((await postWebhook({ ...ping, id: "evt-ping-3" }, WEBHOOK_SECRET)).status, 401);
  const rows = await sql`select delivery_id, outcome from farm.webhook_deliveries order by id`;
  assert.deepEqual(rows.map((r) => r.outcome), ["ping", "ping"]);
});

t("a credited payment arriving through the api webhook route marks the sale paid", async () => {
  const { cashier } = await readyCashier();
  setFetcher(() => Promise.resolve(new Response(JSON.stringify({ code: "PC0000042", status: "open" }), { status: 201 })));
  const sale = { body: await newSale(cashier.token, "10.00") };
  await api("POST", `sales/${sale.body.id}/pay/momo-code`, { token: cashier.token });
  const res = await postWebhook(credited("PC0000042", { amount: 10 }), WEBHOOK_SECRET);
  assert.equal(res.status, 200);
  assert.equal((await api("GET", `sales/${sale.body.id}`, { token: cashier.token })).body.status, "PAID");
});

t("test connection reports a good key, a rejected key and no key", async () => {
  const ceo = await makePerson("CEO");
  setFetcher(() => Promise.resolve(new Response("{}", { status: 404 })));
  assert.equal((await api("POST", "settings/payclaim/test", { token: ceo.token })).body.ok, true);
  setFetcher(() => Promise.resolve(new Response("{}", { status: 401 })));
  const rejected = await api("POST", "settings/payclaim/test", { token: ceo.token });
  assert.equal(rejected.body.ok, false);
  assert.match(rejected.body.message, /rejected/);
  Deno.env.set("PAYCLAIM_API_KEY", "");
  const none = await api("POST", "settings/payclaim/test", { token: ceo.token });
  assert.equal(none.body.ok, false);
  assert.match(none.body.message, /not set/);
});

t("if the encryption key changes, saved secrets read as unreadable and the app keeps working", async () => {
  const ceo = await makePerson("CEO");
  const { cashier } = await readyCashier();
  await api("POST", "settings/payclaim", { token: ceo.token, json: { api_key: NEW_KEY, receiving_number: "0551234567" } });
  const old = Deno.env.get("KYC_ENCRYPTION_KEY")!;
  Deno.env.set("KYC_ENCRYPTION_KEY", btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));
  try {
    const status = await api("GET", "settings/payclaim", { token: ceo.token });
    assert.equal(status.status, 200);
    assert.equal(status.body.api_key.source, "server"); // falls back to the server secret
    assert.equal((await api("GET", "me", { token: cashier.token })).status, 200);
  } finally {
    Deno.env.set("KYC_ENCRYPTION_KEY", old);
  }
});

t("the team list: the CEO sees everyone, a manager only their own cashiers", async () => {
  const ceo = await makePerson("CEO");
  const { cashier, manager } = await readyCashier();
  const other = await readyCashier();
  const all = await api("GET", "team", { token: ceo.token });
  assert.deepEqual(all.body.team.map((m: { role: string }) => m.role).sort(), ["CASHIER", "CASHIER", "MANAGER", "MANAGER"]);
  const mine = await api("GET", "team", { token: manager.token });
  assert.deepEqual(mine.body.team.map((m: { id: number }) => m.id), [cashier.id]);
  assert.ok(!mine.body.team.some((m: { id: number }) => m.id === other.cashier.id));
  assert.equal((await api("GET", "team", { token: cashier.token })).status, 403);
});
