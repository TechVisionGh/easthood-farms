// MySQL/MariaDB query layer that mimics the small slice of the Deno `postgres` interface the business
// modules use, so their logic ports almost unchanged:
//   sql`select ... ${a}`            -> parameterised query, returns an array of rows
//   sql`insert ... returning id`    -> runs the insert, returns [{ id }] (or the named columns)
//   sql(rows, ...cols)              -> a bulk-insert fragment:  insert into t ${sql(rows, "a","b")}
//   sql.json(x)                     -> a JSON string for a JSON column
//   sql.exec`update ...`            -> the raw result header (affectedRows, insertId) for rewritten updates
//   sql.begin(async (tx) => { ... })-> a transaction; tx has the same shape, bound to one connection
// Postgres-only SQL (filter, ilike, make_interval, string_agg, on conflict, ::casts) is rewritten in
// the ported modules themselves; this layer only handles the mechanical interface and strips "farm.".
import mysql from "mysql2/promise";
import { cfg } from "../lib/config.js";

class Bulk {
  constructor(rows, cols) {
    this.rows = rows;
    this.cols = cols;
  }
}

// Turn a tagged template (plus interpolated values) into { text, params }. "farm." is dropped because
// the Postgres code qualifies every table with it and MySQL keeps them unqualified in one database.
function build(strings, values) {
  let text = "";
  const params = [];
  for (let i = 0; i < strings.length; i++) {
    text += strings[i];
    if (i >= values.length) continue;
    const v = values[i];
    if (v instanceof Bulk) {
      const cols = v.cols.map((c) => "`" + c + "`").join(", ");
      const oneRow = "(" + v.cols.map(() => "?").join(", ") + ")";
      text += "(" + cols + ") values " + v.rows.map(() => oneRow).join(", ");
      for (const row of v.rows) for (const c of v.cols) params.push(row[c] === undefined ? null : row[c]);
    } else {
      text += "?";
      params.push(v === undefined ? null : v);
    }
  }
  return { text: text.replace(/\bfarm\./g, ""), params };
}

const RETURNING = /\breturning\s+([\s\S]+?)\s*$/i;

async function runRows(conn, strings, values) {
  const { text, params } = build(strings, values);
  const ret = RETURNING.exec(text);
  if (ret) {
    const base = text.slice(0, ret.index).trimEnd();
    if (!/^\s*insert\s/i.test(base)) {
      // Every update/delete that used RETURNING is rewritten to sql.exec in the ported modules.
      throw new Error("RETURNING is only supported on INSERT here: " + base.slice(0, 80));
    }
    const [res] = await conn.query(base, params);
    const cols = ret[1].trim();
    if (cols === "id") return [{ id: res.insertId }];
    const table = /insert\s+into\s+`?(\w+)`?/i.exec(base)[1];
    const [rows] = await conn.query(`select ${cols} from \`${table}\` where id = ?`, [res.insertId]);
    return rows;
  }
  const [rows] = await conn.query(text, params);
  return Array.isArray(rows) ? rows : [];
}

async function runHeader(conn, strings, values) {
  const { text, params } = build(strings, values);
  const [res] = await conn.query(text, params);
  return res; // { affectedRows, insertId, changedRows, ... }
}

/** The query interface bound to one connection (used inside a transaction). */
function bind(conn) {
  const sql = (first, ...rest) => {
    if (Array.isArray(first) && "raw" in first) return runRows(conn, first, rest); // tagged template
    if (Array.isArray(first)) return new Bulk(first, rest); // sql(rows, ...cols)
    throw new Error("sql() must be called as a template or as sql(rows, ...cols)");
  };
  sql.exec = (strings, ...values) => runHeader(conn, strings, values);
  sql.json = (x) => JSON.stringify(x ?? {});
  sql.begin = () => {
    throw new Error("Nested transactions are not used in this code base.");
  };
  return sql;
}

let pool;

export function initPool() {
  if (pool) return pool;
  const c = cfg();
  pool = mysql.createPool({
    host: c.dbHost,
    port: c.dbPort,
    user: c.dbUser,
    password: c.dbPassword,
    database: c.dbName,
    connectionLimit: c.dbPoolSize,
    waitForConnections: true,
    timezone: "Z", // read/write DATETIME as UTC, matching the Postgres timestamptz behaviour
    charset: "utf8mb4",
    multipleStatements: false,
    decimalNumbers: false, // DECIMAL stays a string, as parseCents expects
    typeCast(field, next) {
      // BOOLEAN is TINYINT(1); return real booleans so the JSON matches the old Postgres output.
      if (field.type === "TINY" && field.length === 1) {
        const v = field.string();
        return v === null ? null : v === "1";
      }
      return next();
    },
  });
  // Every physical connection works in UTC, and in READ COMMITTED so that, like the PostgreSQL the
  // business logic was written for, a locking read inside a transaction sees other transactions'
  // committed changes (e.g. the second cashier racing for the last item sees the stock already taken).
  pool.pool.on("connection", (conn) => {
    conn.query("SET time_zone = '+00:00'");
    conn.query("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED");
  });
  return pool;
}

async function withConn(fn) {
  const conn = await initPool().getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

/** The root interface: each call runs on its own pooled connection. */
export function db() {
  const sql = (first, ...rest) => {
    if (Array.isArray(first) && "raw" in first) return withConn((c) => runRows(c, first, rest));
    if (Array.isArray(first)) return new Bulk(first, rest);
    throw new Error("sql() must be called as a template or as sql(rows, ...cols)");
  };
  sql.exec = (strings, ...values) => withConn((c) => runHeader(c, strings, values));
  sql.json = (x) => JSON.stringify(x ?? {});
  sql.begin = (fn) =>
    withConn(async (conn) => {
      await conn.query("START TRANSACTION");
      try {
        const result = await fn(bind(conn));
        await conn.query("COMMIT");
        return result;
      } catch (e) {
        try {
          await conn.query("ROLLBACK");
        } catch { /* connection already gone */ }
        throw e;
      }
    });
  return sql;
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}

/** Runs a .sql file (schema or seed). Splits on semicolons but respects the $$ / trigger bodies by
 *  using multiple-statement execution on a one-off connection. */
export async function runSqlFile(text) {
  const conn = await mysql.createConnection({
    host: cfg().dbHost, port: cfg().dbPort, user: cfg().dbUser, password: cfg().dbPassword,
    database: cfg().dbName, multipleStatements: true,
  });
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    await conn.query(text);
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    await conn.end();
  }
}
