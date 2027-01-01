// Server entry. Hostinger's Node.js hosting sets PORT; we listen on it.
import fs from "node:fs";
import { createApp } from "./app.js";
import { db, initPool, runSqlFile } from "./db/sql.js";
import { cfg } from "./lib/config.js";
import { tryReconcileEggStock } from "./lib/stock.js";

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
  await runSqlFile(`ALTER TABLE flocks ADD COLUMN IF NOT EXISTS removed_at DATETIME(3) NULL, ADD COLUMN IF NOT EXISTS removed_name VARCHAR(60) NULL, ADD COLUMN IF NOT EXISTS removed_reason VARCHAR(300) NULL, ADD COLUMN IF NOT EXISTS removed_by INT NULL`);
  await runSqlFile(fs.readFileSync(new URL("./db/flock-insights.sql", import.meta.url), "utf8"));
  await runSqlFile(`CREATE TABLE IF NOT EXISTS environment_entries (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id INT NOT NULL,
    record_date DATE NOT NULL,
    water_l DECIMAL(12,2) NOT NULL,
    temperature_c DECIMAL(5,2) NULL,
    humidity_pct DECIMAL(5,2) NULL,
    note VARCHAR(300) NOT NULL DEFAULT '',
    recorded_by INT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY environment_flock_day (flock_id, record_date),
    CHECK (water_l >= 0),
    CHECK (temperature_c BETWEEN -20 AND 70),
    CHECK (humidity_pct BETWEEN 0 AND 100),
    FOREIGN KEY (flock_id) REFERENCES flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (recorded_by) REFERENCES employees(id) ON DELETE RESTRICT
) ENGINE=InnoDB`);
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
  // Feed cost, for per-flock profit (MariaDB supports ADD COLUMN IF NOT EXISTS).
  await runSqlFile(`ALTER TABLE feed_entries ADD COLUMN IF NOT EXISTS cost DECIMAL(12, 2) NOT NULL DEFAULT 0`);
  // Egg grades per flock record, for the production rate.
  for (const col of ["eggs_large", "eggs_medium", "eggs_small", "eggs_cracked"]) {
    await runSqlFile(`ALTER TABLE flock_requests ADD COLUMN IF NOT EXISTS ${col} DECIMAL(12, 2) NOT NULL DEFAULT 0`);
  }
  await runSqlFile(`
    CREATE TABLE IF NOT EXISTS health_events (
      id           BIGINT AUTO_INCREMENT PRIMARY KEY,
      flock_id     INT NOT NULL,
      record_date  DATE NOT NULL,
      kind         VARCHAR(16) NOT NULL,
      name         VARCHAR(120) NOT NULL DEFAULT '',
      cost         DECIMAL(12, 2) NOT NULL DEFAULT 0,
      next_due     DATE NULL,
      note         VARCHAR(300) NOT NULL DEFAULT '',
      recorded_by  INT NOT NULL,
      created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      KEY health_events_flock (flock_id, record_date),
      CONSTRAINT health_kind_check CHECK (kind IN ('VACCINE', 'TREATMENT', 'CHECK', 'OTHER')),
      CONSTRAINT health_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
      CONSTRAINT health_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB`);
  await runSqlFile(`
    CREATE TABLE IF NOT EXISTS weight_entries (
      id           BIGINT AUTO_INCREMENT PRIMARY KEY,
      flock_id     INT NOT NULL,
      record_date  DATE NOT NULL,
      grams        INT NOT NULL,
      sample       INT NOT NULL DEFAULT 1,
      note         VARCHAR(200) NOT NULL DEFAULT '',
      recorded_by  INT NOT NULL,
      created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      KEY weight_entries_flock (flock_id, record_date),
      CONSTRAINT weight_grams_check CHECK (grams > 0),
      CONSTRAINT weight_sample_check CHECK (sample > 0),
      CONSTRAINT weight_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
      CONSTRAINT weight_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB`);
}

async function main() {
  fs.mkdirSync(cfg().uploadsDir, { recursive: true });
  fs.mkdirSync(cfg().apkDir, { recursive: true });
  initPool();
  await ensureSchema();
  await ensureNewTables();
  await tryReconcileEggStock(db());
  let reconciling = false;
  setInterval(async () => {
    if (reconciling) return;
    reconciling = true;
    try { await tryReconcileEggStock(db()); }
    finally { reconciling = false; }
  }, 60_000).unref();
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`Eastward Farms API listening on :${port}`));
}

main().catch((err) => {
  console.error("Eastward Farms API failed to start:", err);
  process.exit(1);
});
