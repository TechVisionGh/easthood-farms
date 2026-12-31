// Desktop integration harness for the production Express/MariaDB implementation.
// The imported test helper refuses non-local databases and resets test data only.
import http from "node:http";
import { createApp } from "../app.js";
import { db } from "../db/sql.js";
import { credited, emails, fakeProvider, resetDatabase, signedWebhook } from "./helpers.js";

if (!process.env.TEST_DATABASE_URL || !["localhost","127.0.0.1"].includes(new URL(process.env.TEST_DATABASE_URL).hostname)) {
  throw new Error("Set TEST_DATABASE_URL to a disposable local MariaDB database.");
}
process.env.BOOTSTRAP_TOKEN = "dev-setup";
await resetDatabase();
fakeProvider({ claim: (b) => ({ status: 200, body: { claimed: true, payment: { ...credited("").data, transaction_id: b.transaction_id, amount: b.amount, reference: null } } }) });
const app = createApp();
const calls = new Set();
const reply = (res, result, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
};
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (!u.pathname.startsWith("/test/")) {
    calls.add(`${req.method} ${u.pathname.replace("/api/v1/", "").replace(/\/$/, "").replace(/\d+/g, "$id")}`);
    return app(req, res);
  }
  try {
    if (u.pathname === "/test/calls") return reply(res, [...calls].sort());
    if (u.pathname === "/test/emails") return reply(res, emails.map(m => JSON.stringify({ textContent: m.text })));
    if (u.pathname === "/test/credit") {
      const r = await signedWebhook(credited(u.searchParams.get("code"), { amount: Number(u.searchParams.get("amount")) }));
      res.writeHead(r.status, { "Content-Type": r.headers.get("Content-Type") || "text/plain" });
      return res.end(await r.text());
    }
    if (u.pathname === "/test/unmatched") {
      const e = credited("");
      const r = await signedWebhook({ ...e, event: "payment.received", data: { ...e.data, reference: null } });
      res.writeHead(r.status, { "Content-Type": r.headers.get("Content-Type") || "text/plain" });
      return res.end(await r.text());
    }
    if (u.pathname === "/test/old-stock-requests") {
      const count = Math.min(Number(u.searchParams.get("count") ?? 1), 5);
      const sql = db();
      const [m] = await sql`select id from farm.employees where role = 'MANAGER' and is_active order by id limit 1`;
      const [p] = await sql`select id from farm.products where name = 'Eggs, Large'`;
      for (let i = 1; i <= count; i++) await sql`insert into farm.stock_requests (product_id, kind, quantity, note, submitted_by) values (${p.id}, 'RECEIVE', ${i}, 'Sent before the change', ${m.id})`;
      return reply(res, { ok: true });
    }
    return reply(res, { error: "Unknown test route" }, 404);
  } catch (err) {
    console.error("Test fixture error", err);
    return reply(res, { error: "Test fixture error" }, 500);
  }
}).listen(Number(process.env.PORT || 8787), "127.0.0.1", () => console.log("MariaDB desktop test server ready"));
