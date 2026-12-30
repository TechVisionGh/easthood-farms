-- Stock control. Managers can only ask for stock to be recorded. Only the CEO approves it, and only
-- approved stock can be sold. Every change to the quantity on hand is a row in an append-only ledger.

create table farm.products (
    id          integer generated always as identity primary key,
    name        text not null,
    unit        text not null default 'each',
    price       numeric(12, 2) not null check (price > 0),
    low_level   numeric(12, 2) not null default 0 check (low_level >= 0),
    is_active   boolean not null default true,
    created_by  integer references farm.employees (id) on delete set null,
    created_at  timestamptz not null default now()
);
create unique index products_name_unique on farm.products (lower(name));

create table farm.stock_requests (
    id            integer generated always as identity primary key,
    product_id    integer not null references farm.products (id) on delete restrict,
    kind          text not null check (kind in ('RECEIVE', 'WRITE_OFF')),
    quantity      numeric(12, 2) not null check (quantity > 0),
    note          text not null default '',
    status        text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
    submitted_by  integer not null references farm.employees (id) on delete restrict,
    submitted_at  timestamptz not null default now(),
    decided_by    integer references farm.employees (id) on delete restrict,
    decided_at    timestamptz,
    decision_note text not null default '',
    approved_quantity numeric(12, 2)
);
create index stock_requests_status on farm.stock_requests (status, submitted_at);

create table farm.stock_movements (
    id          bigint generated always as identity primary key,
    product_id  integer not null references farm.products (id) on delete restrict,
    delta       numeric(12, 2) not null check (delta <> 0),
    reason      text not null check (reason in ('RECEIVED', 'WRITE_OFF', 'SALE', 'SALE_CANCELLED')),
    request_id  integer references farm.stock_requests (id) on delete restrict,
    sale_id     integer references farm.sales (id) on delete restrict,
    actor_id    integer references farm.employees (id) on delete set null,
    note        text not null default '',
    created_at  timestamptz not null default now()
);
create index stock_movements_product on farm.stock_movements (product_id, created_at);

create function farm.refuse_movement_change() returns trigger language plpgsql as $$
begin
    raise exception 'The stock ledger cannot be changed or deleted.';
end $$;
create trigger stock_movements_no_update_delete before update or delete on farm.stock_movements
    for each row execute function farm.refuse_movement_change();
create trigger stock_movements_no_truncate before truncate on farm.stock_movements
    for each statement execute function farm.refuse_movement_change();

alter table farm.sale_items add column product_id integer references farm.products (id) on delete restrict;

alter table farm.products enable row level security;
alter table farm.stock_requests enable row level security;
alter table farm.stock_movements enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.products, farm.stock_requests, farm.stock_movements from %I', r);
        end if;
    end loop;
end $$;
