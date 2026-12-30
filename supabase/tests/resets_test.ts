// Password resets: requests wait for the CEO, the code is emailed only to the CEO on approval,
// codes expire and lock after wrong tries, and the CEO can recover their own account by email.
import assert from "node:assert/strict";
import { api, makePerson, PASSWORD, resetDatabase, sql } from "./helpers.ts";
import { setEmailFetcher } from "../functions/_shared/email.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

interface Sent { to: string; subject: string; text: string; key: string }

function captureEmail(status = 201): Sent[] {
  const sent: Sent[] = [];
  setEmailFetcher((_url, init) => {
    const body = JSON.parse(String(init?.body));
    sent.push({
      to: body.to[0].email, subject: body.subject, text: body.textContent,
      key: (init?.headers as Record<string, string>)["api-key"],
    });
    return Promise.resolve(new Response("{}", { status }));
  });
  return sent;
}

const codeIn = (text: string): string => /Code: ([A-Z0-9]{4}-[A-Z0-9]{4})|code is: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text)!.slice(1).find(Boolean)!;

async function emailReady(ceoToken: string) {
  const r = await api("POST", "settings/email", {
    token: ceoToken,
    json: { api_key: "xkeysib-test-key-1234567890", sender: "hello@easthoodfarms.test", ceo_email: "Boss@Example.com" },
  });
  assert.equal(r.status, 200);
  return r;
}

t("email settings: CEO only, key encrypted and never returned, test email works", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  assert.equal((await api("GET", "settings/email", { token: manager.token })).status, 403);
  assert.equal((await api("POST", "settings/email", { token: ceo.token, json: {} })).status, 400);
  assert.equal((await api("POST", "settings/email", { token: ceo.token, json: { ceo_email: "nope" } })).status, 400);
  const sent = captureEmail();
  const r = await emailReady(ceo.token);
  assert.equal(r.body.ready, true);
  assert.equal(r.body.ceo_email, "boss@example.com");
  assert.ok(!JSON.stringify(r.body).includes("xkeysib-test-key"));
  const [row] = await sql`select value from farm.app_settings where key = 'brevo_api_key'`;
  assert.match(row.value, /^v1\./);
  const test = await api("POST", "settings/email/test", { token: ceo.token });
  assert.equal(test.body.ok, true);
  assert.equal(sent[0].to, "boss@example.com");
  assert.equal(sent[0].key, "xkeysib-test-key-1234567890");
});

t("a cashier's request waits: no email until the CEO approves, and the code goes to the CEO only", async () => {
  const ceo = await makePerson("CEO");
  const cashier = await makePerson("CASHIER", { reportsTo: (await makePerson("MANAGER")).id });
  await emailReady(ceo.token);
  const sent = captureEmail();

  const ask = await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  assert.equal(ask.status, 200);
  assert.equal(sent.length, 0, "nothing is emailed before approval");

  const list = await api("GET", "resets", { token: ceo.token });
  assert.equal(list.body.requests.length, 1);
  assert.equal(list.body.requests[0].username, cashier.username);

  // before approval no code exists, so a guess fails
  const early = await api("POST", "auth/reset", { json: { username: cashier.username, code: "AAAA-AAAA", password: "a brand new password" } });
  assert.equal(early.status, 400);

  const ok = await api("POST", "resets/" + list.body.requests[0].id + "/approve", { token: ceo.token });
  assert.equal(ok.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "boss@example.com");
  const code = codeIn(sent[0].text);

  const done = await api("POST", "auth/reset", { json: { username: cashier.username, code: code.toLowerCase().replace("-", " "), password: "a brand new password" } });
  assert.equal(done.status, 200);
  // old token revoked, old password gone, new password works, code cannot be reused
  assert.equal((await api("GET", "me", { token: cashier.token })).status, 401);
  assert.equal((await api("POST", "auth/login", { json: { username: cashier.username, password: PASSWORD, role: "CASHIER" } })).status, 401);
  assert.equal((await api("POST", "auth/login", { json: { username: cashier.username, password: "a brand new password", role: "CASHIER" } })).status, 200);
  assert.equal((await api("POST", "auth/reset", { json: { username: cashier.username, code, password: "another long password" } })).status, 400);
  assert.equal((await api("GET", "resets", { token: ceo.token })).body.requests.length, 0);
});

t("only the CEO can see, approve or deny requests", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req] = await sql`select id from farm.password_resets`;
  for (const who of [manager, cashier]) {
    assert.equal((await api("GET", "resets", { token: who.token })).status, 403);
    assert.equal((await api("POST", `resets/${req.id}/approve`, { token: who.token })).status, 403);
    assert.equal((await api("POST", `resets/${req.id}/deny`, { token: who.token })).status, 403);
  }
  assert.equal((await api("POST", `resets/${req.id}/deny`, { token: ceo.token })).status, 200);
  assert.equal((await api("POST", `resets/${req.id}/deny`, { token: ceo.token })).status, 409);
});

t("approval fails cleanly when email is not set up or the email service fails", async () => {
  const ceo = await makePerson("CEO");
  const cashier = await makePerson("CASHIER", { reportsTo: (await makePerson("MANAGER")).id });
  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req] = await sql`select id from farm.password_resets`;
  const none = await api("POST", `resets/${req.id}/approve`, { token: ceo.token });
  assert.equal(none.status, 409);
  assert.match(none.body.error, /Email setup/);

  await emailReady(ceo.token);
  captureEmail(401);
  const rejected = await api("POST", `resets/${req.id}/approve`, { token: ceo.token });
  assert.equal(rejected.status, 502);
  const [still] = await sql`select status, code_hash from farm.password_resets where id = ${req.id}`;
  assert.equal(still.status, "REQUESTED");
  assert.equal(still.code_hash, "");
});

t("wrong codes are counted, five tries lock the code, expired codes fail, codes are not stored", async () => {
  const ceo = await makePerson("CEO");
  const cashier = await makePerson("CASHIER", { reportsTo: (await makePerson("MANAGER")).id });
  await emailReady(ceo.token);
  const sent = captureEmail();
  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req] = await sql`select id from farm.password_resets`;
  await api("POST", `resets/${req.id}/approve`, { token: ceo.token });
  const code = codeIn(sent[0].text);
  const [stored] = await sql`select code_hash from farm.password_resets where id = ${req.id}`;
  assert.ok(!stored.code_hash.includes(code.replace("-", "")));

  const reset = (c: string) => api("POST", "auth/reset", { json: { username: cashier.username, code: c, password: "a brand new password" } });
  for (let i = 0; i < 5; i++) assert.equal((await reset("ZZZZ-ZZZZ")).status, 400);
  assert.equal((await reset(code)).status, 400, "the right code no longer works after five wrong tries");

  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req2] = await sql`select id from farm.password_resets where status = 'REQUESTED'`;
  await api("POST", `resets/${req2.id}/approve`, { token: ceo.token });
  const code2 = codeIn(sent[1].text);
  await sql`update farm.password_resets set expires_at = now() - interval '1 minute' where id = ${req2.id}`;
  assert.equal((await reset(code2)).status, 400);
});

t("short passwords are refused and requests are rate limited without leaking who exists", async () => {
  const ceo = await makePerson("CEO");
  const cashier = await makePerson("CASHIER", { reportsTo: (await makePerson("MANAGER")).id });
  await emailReady(ceo.token);
  captureEmail();
  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req] = await sql`select id from farm.password_resets`;
  await api("POST", `resets/${req.id}/approve`, { token: ceo.token });
  assert.equal((await api("POST", "auth/reset", { json: { username: cashier.username, code: "AAAA-AAAA", password: "short" } })).status, 400);

  const real = await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const ghost = await api("POST", "auth/forgot", { json: { username: "nobody-here", role: "CASHIER" } });
  const wrongRole = await api("POST", "auth/forgot", { json: { username: cashier.username, role: "MANAGER" } });
  assert.deepEqual([ghost.status, wrongRole.status], [real.status, real.status]);
  assert.deepEqual(ghost.body, real.body);
  assert.equal((await sql`select 1 from farm.password_resets`).length, 1);
});

t("CEO recovery: the code is emailed straight to the saved CEO address, no approval", async () => {
  const ceo = await makePerson("CEO");
  await emailReady(ceo.token);
  const sent = captureEmail();
  const r = await api("POST", "auth/forgot", { json: { username: ceo.username, role: "CEO" } });
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "boss@example.com");
  const done = await api("POST", "auth/reset", { json: { username: ceo.username, code: codeIn(sent[0].text), password: "my new ceo password" } });
  assert.equal(done.status, 200);
  assert.equal((await api("POST", "auth/login", { json: { username: ceo.username, password: "my new ceo password", role: "CEO" } })).status, 200);
});

t("CEO recovery without a saved email sends nothing and says nothing different", async () => {
  const ceo = await makePerson("CEO");
  const sent = captureEmail();
  const r = await api("POST", "auth/forgot", { json: { username: ceo.username, role: "CEO" } });
  assert.equal(r.status, 200);
  assert.equal(sent.length, 0);
  assert.equal((await sql`select 1 from farm.password_resets`).length, 0);
});

t("the CEO can type a new password for a request, which signs the person out", async () => {
  const ceo = await makePerson("CEO");
  const manager = await makePerson("MANAGER");
  const cashier = await makePerson("CASHIER", { reportsTo: manager.id });
  await api("POST", "auth/forgot", { json: { username: cashier.username, role: "CASHIER" } });
  const [req] = await sql`select id from farm.password_resets`;
  assert.equal((await api("POST", `resets/${req.id}/set-password`, { token: manager.token, json: { password: "a brand new password" } })).status, 403);
  assert.equal((await api("POST", `resets/${req.id}/set-password`, { token: ceo.token, json: { password: "short" } })).status, 400);
  const ok = await api("POST", `resets/${req.id}/set-password`, { token: ceo.token, json: { password: "a brand new password" } });
  assert.equal(ok.status, 200);
  assert.equal((await api("GET", "me", { token: cashier.token })).status, 401);
  assert.equal((await api("POST", "auth/login", { json: { username: cashier.username, password: "a brand new password", role: "CASHIER" } })).status, 200);
  assert.equal((await api("GET", "resets", { token: ceo.token })).body.requests.length, 0);
  assert.equal((await api("POST", `resets/${req.id}/set-password`, { token: ceo.token, json: { password: "another new password" } })).status, 404);
});

t("sessions slide: using the app pushes the expiry out, so active people stay signed in", async () => {
  const cashier = await makePerson("CASHIER", { reportsTo: (await makePerson("MANAGER")).id });
  await sql`update farm.api_tokens set expires_at = now() + interval '1 day' where employee_id = ${cashier.id}`;
  assert.equal((await api("GET", "me", { token: cashier.token })).status, 200);
  const [row] = await sql`select (expires_at > now() + interval '50 days') as long from farm.api_tokens where employee_id = ${cashier.id}`;
  assert.equal(row.long, true);
  await sql`update farm.api_tokens set expires_at = now() - interval '1 minute' where employee_id = ${cashier.id}`;
  assert.equal((await api("GET", "me", { token: cashier.token })).status, 401);
});
