-- Eastward Farms schema.
-- Everything lives in the private schema "farm", which Supabase does NOT expose through its public
-- data API. Row Level Security is also switched on for every table and nothing is granted to the
-- API roles (anon, authenticated), so a leaked anon key cannot read staff, KYC or sales data.
-- The edge functions connect with the database owner role, which is how they reach these tables.

create schema if not exists farm;
revoke all on schema farm from public;

-- ------------------------------------------------------------------ staff

create table farm.employees (
    id            integer generated always as identity primary key,
    username      text not null,
    password_hash text not null,
    role          text not null check (role in ('CEO', 'MANAGER', 'CASHIER')),
    full_name     text not null default '',
    employee_code text unique,
    phone         text not null default '',
    branch        text not null default '',
    reports_to    integer references farm.employees (id) on delete set null,
    is_active     boolean not null default true,
    created_at    timestamptz not null default now(),
    constraint only_cashiers_report check (reports_to is null or role = 'CASHIER')
);
create unique index employees_username_lower on farm.employees (lower(username));

create table farm.api_tokens (
    id           integer generated always as identity primary key,
    employee_id  integer not null references farm.employees (id) on delete cascade,
    key_hash     text not null unique,          -- sha256 of the token; the token itself is never stored
    device_name  text not null default '',
    created_at   timestamptz not null default now(),
    last_used_at timestamptz,
    expires_at   timestamptz not null,
    revoked_at   timestamptz
);
create index api_tokens_employee on farm.api_tokens (employee_id) where revoked_at is null;

-- ------------------------------------------------------------------ KYC, consent, shifts, location

create table farm.kyc_profiles (
    id                      integer generated always as identity primary key,
    employee_id             integer not null unique references farm.employees (id) on delete cascade,
    status                  text not null default 'NOT_SUBMITTED'
                            check (status in ('NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED')),
    legal_name              text not null default '',
    date_of_birth           date,
    residential_address     text not null default '',
    emergency_contact_name  text not null default '',
    emergency_contact_phone text not null default '',
    id_type                 text not null default 'Ghana Card',
    id_number_encrypted     text not null default '',   -- AES-GCM, key held only by the edge function
    id_number_last4         text not null default '',
    id_front_path           text not null default '',   -- object path in the private "kyc" bucket
    selfie_path             text not null default '',
    submitted_at            timestamptz,
    reviewed_by             integer references farm.employees (id) on delete set null,
    reviewed_at             timestamptz,
    review_note             text not null default ''
);

create table farm.location_consents (
    id           integer generated always as identity primary key,
    employee_id  integer not null unique references farm.employees (id) on delete cascade,
    granted      boolean not null default false,
    granted_at   timestamptz,
    revoked_at   timestamptz,
    text_version text not null default ''
);

create table farm.work_sessions (
    id                  integer generated always as identity primary key,
    employee_id         integer not null references farm.employees (id) on delete restrict,
    clock_in_at         timestamptz not null default now(),
    clock_out_at        timestamptz,
    clock_in_latitude   numeric(9, 6),
    clock_in_longitude  numeric(9, 6),
    clock_out_latitude  numeric(9, 6),
    clock_out_longitude numeric(9, 6)
);
create unique index one_open_work_session_per_employee
    on farm.work_sessions (employee_id) where clock_out_at is null;

create table farm.location_pings (
    id             bigint generated always as identity primary key,
    employee_id    integer not null references farm.employees (id) on delete cascade,
    work_session_id integer references farm.work_sessions (id) on delete set null,
    kind           text not null default 'POSITION'
                   check (kind in ('POSITION', 'PERMISSION_GRANTED', 'PERMISSION_DENIED', 'POSITION_UNAVAILABLE')),
    latitude       numeric(9, 6) check (latitude between -90 and 90),
    longitude      numeric(9, 6) check (longitude between -180 and 180),
    accuracy_m     double precision,
    recorded_at    timestamptz not null,                -- device clock, kept for reference
    received_at    timestamptz not null default now(),  -- server clock, authoritative
    ip_address     text
);
create index location_pings_employee_received on farm.location_pings (employee_id, received_at desc);

-- ------------------------------------------------------------------ audit (append only)

create table farm.audit_events (
    id          bigint generated always as identity primary key,
    actor_id    integer references farm.employees (id) on delete set null,
    action      text not null,
    target_type text not null default '',
    target_id   text not null default '',
    detail      jsonb not null default '{}'::jsonb,
    ip_address  text,
    created_at  timestamptz not null default now()
);
create index audit_events_action_time on farm.audit_events (action, created_at desc);

create function farm.refuse_audit_change() returns trigger language plpgsql
set search_path = ''
as $$
begin
    raise exception 'Audit events cannot be modified or deleted.';
end $$;

create trigger audit_events_no_update_delete
    before update or delete on farm.audit_events
    for each row execute function farm.refuse_audit_change();
create trigger audit_events_no_truncate
    before truncate on farm.audit_events
    for each statement execute function farm.refuse_audit_change();

-- ------------------------------------------------------------------ sales and payments

create table farm.sales (
    id              integer generated always as identity primary key,
    reference       text not null unique,
    cashier_id      integer not null references farm.employees (id) on delete restrict,
    work_session_id integer not null references farm.work_sessions (id) on delete restrict,
    branch          text not null default '',
    customer_name   text not null default '',
    customer_phone  text not null default '',
    total_amount    numeric(12, 2) not null,
    status          text not null default 'OPEN' check (status in ('OPEN', 'PAID', 'CANCELLED')),
    created_at      timestamptz not null default now(),
    completed_at    timestamptz,
    constraint sale_total_positive check (total_amount > 0)
);
create index sales_session on farm.sales (work_session_id);
create index sales_cashier on farm.sales (cashier_id);

create table farm.sale_items (
    id          integer generated always as identity primary key,
    sale_id     integer not null references farm.sales (id) on delete cascade,
    description text not null,
    quantity    numeric(10, 2) not null check (quantity > 0),
    unit_price  numeric(12, 2) not null check (unit_price > 0)
);
create index sale_items_sale on farm.sale_items (sale_id);

create table farm.payments (
    id                      integer generated always as identity primary key,
    reference               text not null unique,
    sale_id                 integer not null references farm.sales (id) on delete restrict,
    method                  text not null check (method in ('CASH', 'MOMO_REFERENCE', 'MOMO_CLAIM')),
    status                  text not null default 'PENDING'
                            check (status in ('PENDING', 'SUCCESSFUL', 'FAILED', 'EXPIRED', 'CANCELLED', 'REVERSED')),
    recorded_by             integer not null references farm.employees (id) on delete restrict,
    amount                  numeric(12, 2) not null,
    amount_tendered         numeric(12, 2),
    change_given            numeric(12, 2) not null default 0,
    provider_reference_code text unique,
    provider_payment_id     text unique,
    provider_transaction_id text unique,
    network                 text not null default '',
    payer_name              text not null default '',
    balance_verified        boolean,
    expires_at              timestamptz,
    failure_reason          text not null default '',
    created_at              timestamptz not null default now(),
    confirmed_at            timestamptz,
    constraint payment_amount_positive check (amount > 0)
);
create index payments_sale on farm.payments (sale_id);

-- ------------------------------------------------------------------ Pay and Claim bookkeeping

create table farm.webhook_deliveries (
    id                  integer generated always as identity primary key,
    delivery_id         text not null unique,   -- makes provider retries idempotent
    event               text not null,
    provider_payment_id text not null default '',
    payload             jsonb not null,
    outcome             text not null default '',
    received_at         timestamptz not null default now()
);

-- Provider payments we heard about but did not credit. Never counted as revenue.
create table farm.unmatched_provider_payments (
    id                  integer generated always as identity primary key,
    provider_payment_id text not null unique,
    reason              text not null check (reason in
                        ('RECEIVED_NO_CODE', 'REFERENCE_MISMATCH', 'HELD', 'AMOUNT_MISMATCH', 'LATE_CREDIT')),
    transaction_id      text not null default '',
    network             text not null default '',
    amount              numeric(12, 2),
    payer_name          text not null default '',
    reference_code      text not null default '',
    raw                 jsonb not null default '{}'::jsonb,
    created_at          timestamptz not null default now(),
    resolved            boolean not null default false,
    resolution_note     text not null default ''
);

-- ------------------------------------------------------------------ lock everything down

do $$
declare t record;
begin
    for t in select tablename from pg_tables where schemaname = 'farm' loop
        execute format('alter table farm.%I enable row level security', t.tablename);
    end loop;
end $$;

-- No policies are created on purpose: with RLS on and no policy, the API roles see nothing.
-- Belt and braces: also make sure no default privileges leak to them.
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on all tables in schema farm from anon';
        execute 'revoke all on all sequences in schema farm from anon';
        execute 'revoke all on all functions in schema farm from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on all tables in schema farm from authenticated';
        execute 'revoke all on all sequences in schema farm from authenticated';
        execute 'revoke all on all functions in schema farm from authenticated';
    end if;
end $$;

-- ------------------------------------------------------------------ private storage bucket for KYC photos

do $$
begin
    if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
        insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        values ('kyc', 'kyc', false, 5242880, array['image/jpeg', 'image/png'])
        on conflict (id) do update set public = false;
    end if;
end $$;
