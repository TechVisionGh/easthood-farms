-- Flock (bird) records: how many birds the farm has, and every death, cull, sale and addition.
-- Managers submit the daily numbers, the CEO approves, and the CEO's figure is the one that counts.

create table farm.flocks (
    id          integer generated always as identity primary key,
    name        text not null unique,
    breed       text not null default '',
    placed_date date not null,
    is_active   boolean not null default true,
    created_by  integer not null references farm.employees (id) on delete restrict,
    created_at  timestamptz not null default now()
);

create table farm.flock_requests (
    id            integer generated always as identity primary key,
    flock_id      integer not null references farm.flocks (id) on delete restrict,
    record_date   date not null,
    deaths        integer not null default 0 check (deaths >= 0),
    culled        integer not null default 0 check (culled >= 0),
    sold          integer not null default 0 check (sold >= 0),
    added         integer not null default 0 check (added >= 0),
    eggs          numeric(12, 2) not null default 0 check (eggs >= 0),
    cause         text not null default '',
    note          text not null default '',
    status        text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
    submitted_by  integer not null references farm.employees (id) on delete restrict,
    submitted_at  timestamptz not null default now(),
    decided_by    integer references farm.employees (id) on delete restrict,
    decided_at    timestamptz,
    decision_note text not null default ''
);
-- One live record per flock per day, so nobody can count the same day twice.
create unique index flock_requests_one_per_day on farm.flock_requests (flock_id, record_date)
    where status in ('PENDING', 'APPROVED');

create table farm.flock_movements (
    id             bigint generated always as identity primary key,
    flock_id       integer not null references farm.flocks (id) on delete restrict,
    delta          integer not null check (delta <> 0),
    reason         text not null check (reason in ('PLACED', 'ADDED', 'DEATH', 'CULL', 'SOLD')),
    effective_date date not null,
    request_id     integer references farm.flock_requests (id) on delete restrict,
    actor_id       integer not null references farm.employees (id) on delete restrict,
    cause          text not null default '',
    created_at     timestamptz not null default now()
);
create index flock_movements_flock on farm.flock_movements (flock_id, effective_date);

create trigger flock_movements_no_update_delete before update or delete on farm.flock_movements
    for each row execute function farm.refuse_movement_change();
create trigger flock_movements_no_truncate before truncate on farm.flock_movements
    for each statement execute function farm.refuse_movement_change();

alter table farm.flocks enable row level security;
alter table farm.flock_requests enable row level security;
alter table farm.flock_movements enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.flocks, farm.flock_requests, farm.flock_movements from %I', r);
        end if;
    end loop;
end $$;
