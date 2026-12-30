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
  console.log("Eastward Farms API: schema created on first boot.");
}

// Tables added after the first release. Each is "create table if not exists", so this is safe to run
// on every boot and on a brand-new database alike: it only fills in what the initial schema lacks.
async function ensureNewTables() {
  await runSqlFile(`
    CREATE TABLE IF NOT EXISTS feed_entries (
      id           BIGINT AUTO_INCREMENT PRIMARY KEY,
      flock_id     INT NOT NULL,
      record_date  DATE NOT NULL,
      kg           DECIMAL(12, 2) NOT NULL,
      note         VARCHAR(200) NOT NULL DEFAULT '',
      recorded_by  INT NOT NULL,
      created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      KEY feed_entries_flock (flock_id, record_date),
      CONSTRAINT feed_kg_check CHECK (kg > 0),
      CONSTRAINT feed_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
      CONSTRAINT feed_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB`);
}

async function main() {
  fs.mkdirSync(cfg().uploadsDir, { recursive: true });
  fs.mkdirSync(cfg().apkDir, { recursive: true });
  initPool();
  await ensureSchema();
  await ensureNewTables();
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`Eastward Farms API listening on :${port}`));
}

main().catch((err) => {
  console.error("Eastward Farms API failed to start:", err);
  process.exit(1);
});
