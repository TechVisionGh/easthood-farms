-- Feed consumption per flock, for feed tracking and the feed-conversion ratio (FCR).
create table farm.feed_entries (
    id           bigint generated always as identity primary key,
    flock_id     integer not null references farm.flocks (id) on delete restrict,
    record_date  date not null,
    kg           numeric(12, 2) not null check (kg > 0),
    note         text not null default '',
    recorded_by  integer not null references farm.employees (id) on delete restrict,
    created_at   timestamptz not null default now()
);
create index feed_entries_flock on farm.feed_entries (flock_id, record_date);

alter table farm.feed_entries enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.feed_entries from %I', r);
        end if;
    end loop;
end $$;
