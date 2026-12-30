-- Daily water and poultry-house conditions, recorded by authorized staff.
create table farm.environment_entries (
    id bigint generated always as identity primary key,
    flock_id integer not null references farm.flocks(id) on delete restrict,
    record_date date not null,
    water_l numeric(12,2) not null check (water_l >= 0),
    temperature_c numeric(5,2) check (temperature_c between -20 and 70),
    humidity_pct numeric(5,2) check (humidity_pct between 0 and 100),
    note text not null default '',
    recorded_by integer not null references farm.employees(id) on delete restrict,
    created_at timestamptz not null default now(),
    unique(flock_id, record_date)
);
alter table farm.environment_entries enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.environment_entries from %I', r);
        end if;
    end loop;
end $$;
