// Checks on the database itself: audit immutability and the lockdown that keeps Supabase's public
// data API (anon and authenticated roles) away from staff, KYC and sales data.
import assert from "node:assert/strict";
import { makePerson, resetDatabase, sql } from "./helpers.ts";
import { audit } from "../functions/_shared/audit.ts";

const t = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, sanitizeOps: false, sanitizeResources: false, fn: async () => { await resetDatabase(); await fn(); } });

t("audit events cannot be changed, deleted or truncated", async () => {
  const p = await makePerson("CASHIER");
  await audit(sql, p.id, "test.event");
  await assert.rejects(sql`update farm.audit_events set action = 'x'`, /cannot be modified/);
  await assert.rejects(sql`delete from farm.audit_events`, /cannot be modified/);
  await assert.rejects(sql`truncate farm.audit_events`, /cannot be modified/);
});

t("every table has row level security switched on", async () => {
  const rows = await sql`select c.relname, c.relrowsecurity
                         from pg_class c join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'farm' and c.relkind = 'r'`;
  assert.ok(rows.length >= 12);
  for (const r of rows) assert.ok(r.relrowsecurity, `${r.relname} is not locked down`);
});

t("the API roles (anon, authenticated) cannot read any farm table", async () => {
  // Local Postgres has no Supabase roles, so create stand-ins and give them the same default grants
  // Supabase gives: usage on public only. The migration must leave farm closed to them.
  for (const role of ["anon", "authenticated"]) {
    await sql.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} nologin; end if; end $$`);
  }
  // Re-apply the lockdown part now that the roles exist, exactly as it runs on Supabase.
  await resetDatabase();
  await makePerson("CEO");
  const tables = await sql`select tablename from pg_tables where schemaname = 'farm'`;
  for (const role of ["anon", "authenticated"]) {
    for (const { tablename } of tables) {
      await assert.rejects(
        sql.begin(async (tx) => {
          await tx.unsafe(`set local role ${role}`);
          await tx.unsafe(`select * from farm.${tablename}`);
        }),
        /permission denied/,
        `${role} could read farm.${tablename}`,
      );
    }
  }
});

t("amounts and statuses are constrained by the database, not just the code", async () => {
  const p = await makePerson("CASHIER");
  const [s] = await sql`insert into farm.work_sessions (employee_id) values (${p.id}) returning id`;
  await assert.rejects(
    sql`insert into farm.sales (reference, cashier_id, work_session_id, total_amount) values ('x', ${p.id}, ${s.id}, 0)`,
    /sale_total_positive/,
  );
  await assert.rejects(
    sql`insert into farm.work_sessions (employee_id) values (${p.id})`,
    /one_open_work_session_per_employee/,
  );
  await assert.rejects(
    sql`insert into farm.employees (username, password_hash, role, reports_to) values ('m', 'x', 'MANAGER', ${p.id})`,
    /only_cashiers_report/,
  );
});
