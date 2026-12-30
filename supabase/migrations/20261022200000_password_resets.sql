-- Password reset requests. A cashier or manager asks; only the CEO can approve; the code goes to the
-- CEO's email, never to the requester. The CEO can also recover their own account by email.
-- Codes are stored only as a hash, expire, and stop working after a few wrong tries.

create table farm.password_resets (
    id          integer generated always as identity primary key,
    employee_id integer not null references farm.employees (id) on delete cascade,
    status      text not null default 'REQUESTED'
                check (status in ('REQUESTED', 'APPROVED', 'USED', 'DENIED', 'EXPIRED')),
    code_hash   text not null default '',
    attempts    integer not null default 0,
    created_at  timestamptz not null default now(),
    decided_at  timestamptz,
    decided_by  integer references farm.employees (id) on delete set null,
    expires_at  timestamptz
);

-- One open request per person at a time.
create unique index password_resets_one_open
    on farm.password_resets (employee_id) where status in ('REQUESTED', 'APPROVED');
create index password_resets_recent on farm.password_resets (employee_id, created_at desc);

alter table farm.password_resets enable row level security;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on farm.password_resets from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on farm.password_resets from authenticated';
    end if;
end $$;
