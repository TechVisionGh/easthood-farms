// Server entry. Hostinger's Node.js hosting sets PORT; we listen on it.
import fs from "node:fs";
import { createApp } from "./app.js";
import { db, initPool, runSqlFile } from "./db/sql.js";
import { cfg } from "./lib/config.js";

// Create the schema on first boot only. This is safe to run on every start: it loads the schema
// just once, when the core table is missing (a fresh database). On a database that already has the
// tables it does nothing, so existing data is never touched.
async function ensureSchema() {
  const rows = await db()`show tables like 'employees'`;
  if (rows.length) return; // already migrated
  const schema = fs.readFileSync(new URL("./db/schema.sql", import.meta.url), "utf8");
  await runSqlFile(schema);
  console.log("Easthood Farms API: schema created on first boot.");
}

async function main() {
  fs.mkdirSync(cfg().uploadsDir, { recursive: true });
  fs.mkdirSync(cfg().apkDir, { recursive: true });
  initPool();
  await ensureSchema();
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`Easthood Farms API listening on :${port}`));
}

main().catch((err) => {
  console.error("Easthood Farms API failed to start:", err);
  process.exit(1);
});
