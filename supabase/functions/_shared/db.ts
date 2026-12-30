import postgres from "npm:postgres@3.4.5";
import { cfg } from "./config.ts";

export type Sql = ReturnType<typeof postgres>;
// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;

let shared: Sql | undefined;

/** One pooled client per function instance. `prepare: false` keeps it compatible with Supabase's pooler. */
export function db(): Sql {
  if (!shared) {
    const url = cfg().databaseUrl;
    if (!url) throw new Error("DATABASE_URL (or SUPABASE_DB_URL) is not set.");
    shared = postgres(url, {
      prepare: false,
      max: 4,
      idle_timeout: 20,
      connect_timeout: 10,
      onnotice: () => {},
    });
  }
  return shared;
}

/** Tests replace the client; production never calls this. */
export function setDb(client: Sql | undefined): void {
  shared = client;
}
