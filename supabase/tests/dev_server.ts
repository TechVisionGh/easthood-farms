// The real API on this computer, for trying the apps and for the desktop end-to-end test. Payments, email and photo
// storage are stand-ins, and the database is WIPED at start. Never point it at a real database.
//   TEST_DATABASE_URL=postgres://localhost/ef_dev deno run -A supabase/tests/dev_server.ts
// Extra test addresses: POST /test/credit?code=..&amount=.. (a paid code), GET /test/emails, GET /test/calls (addresses used), POST /test/unmatched
import { handler } from "../functions/api/handler.ts";
import { setEmailFetcher } from "../functions/_shared/email.ts";
import { credited, fakeProvider, resetDatabase, signedWebhook } from "./helpers.ts";

const host = new URL(Deno.env.get("TEST_DATABASE_URL") ?? "postgres://localhost").hostname;
if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("This wipes the database, so it only runs against localhost.");

await resetDatabase();
Deno.env.set("BOOTSTRAP_TOKEN", "dev-setup");
Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
fakeProvider({ claim: (b) => ({ status: 200, body: { claimed: true, payment: { ...credited("").data, transaction_id: b.transaction_id, amount: b.amount, reference: null } } }) });
const emails: string[] = [];
const calls = new Set<string>();
setEmailFetcher((_u, init) => { emails.push(String(init?.body)); return Promise.resolve(new Response("{}", { status: 201 })); });

Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8787), hostname: "127.0.0.1" }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/test/calls") return Response.json([...calls].sort());
  if (!u.pathname.startsWith("/test/")) calls.add(`${req.method} ${u.pathname.replace("/api/v1/", "").replace(/\/$/, "").replace(/\d+/g, "$id")}`);
  if (u.pathname === "/test/emails") return Response.json(emails);
  if (u.pathname === "/test/credit") return await signedWebhook(credited(u.searchParams.get("code")!, { amount: Number(u.searchParams.get("amount")) }));
  if (u.pathname === "/test/unmatched") {
    const e = credited("");
    return await signedWebhook({ ...e, event: "payment.received", data: { ...e.data, reference: null } });
  }
  return await handler(req);
});
