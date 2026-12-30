-- Vaccination/health events and weight/growth per flock, plus a feed cost for per-flock profit.
alter table farm.feed_entries add column if not exists cost numeric(12, 2) not null default 0;

create table farm.health_events (
    id           bigint generated always as identity primary key,
    flock_id     integer not null references farm.flocks (id) on delete restrict,
    record_date  date not null,
    kind         text not null check (kind in ('VACCINE', 'TREATMENT', 'CHECK', 'OTHER')),
    name         text not null default '',
    cost         numeric(12, 2) not null default 0,
    next_due     date,
    note         text not null default '',
    recorded_by  integer not null references farm.employees (id) on delete restrict,
    created_at   timestamptz not null default now()
);
create index health_events_flock on farm.health_events (flock_id, record_date);

create table farm.weight_entries (
    id           bigint generated always as identity primary key,
    flock_id     integer not null references farm.flocks (id) on delete restrict,
    record_date  date not null,
    grams        integer not null check (grams > 0),
    sample       integer not null default 1 check (sample > 0),
    note         text not null default '',
    recorded_by  integer not null references farm.employees (id) on delete restrict,
    created_at   timestamptz not null default now()
);
create index weight_entries_flock on farm.weight_entries (flock_id, record_date);

alter table farm.health_events enable row level security;
alter table farm.weight_entries enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.health_events, farm.weight_entries from %I', r);
        end if;
    end loop;
end $$;
