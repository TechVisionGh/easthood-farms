// Applies db/schema.sql to the configured database. Safe to run on an empty database; it drops and
// recreates the farm tables, so never point it at a database that holds other data.
import fs from "node:fs";
import { runSqlFile, closePool } from "./db/sql.js";

const schema = fs.readFileSync(new URL("./db/schema.sql", import.meta.url), "utf8");
await runSqlFile(schema);
console.log("Eastward Farms schema applied.");
await closePool();
