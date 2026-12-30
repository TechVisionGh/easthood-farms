-- Credit sales, expenditure, and dated stock entries (so a day's opening balance can be worked out).

alter table farm.sales drop constraint if exists sales_status_check;
alter table farm.sales add constraint sales_status_check check (status in ('OPEN', 'CREDIT', 'PAID', 'CANCELLED'));
alter table farm.sales add column is_credit boolean not null default false;
create index sales_credit_open on farm.sales (created_at) where status = 'CREDIT';

alter table farm.stock_requests add column record_date date not null default current_date;
alter table farm.stock_movements add column effective_date date not null default current_date;
create index stock_movements_date on farm.stock_movements (effective_date);

create table farm.expenses (
    id           integer generated always as identity primary key,
    expense_date date not null,
    category     text not null,
    item         text not null default '',
    description  text not null default '',
    quantity     numeric(12, 2),
    amount       numeric(12, 2) not null check (amount > 0),
    payee        text not null default '',
    recorded_by  integer not null references farm.employees (id) on delete restrict,
    created_at   timestamptz not null default now(),
    voided_at    timestamptz,
    voided_by    integer references farm.employees (id) on delete restrict,
    void_reason  text not null default ''
);
create index expenses_date on farm.expenses (expense_date);

alter table farm.expenses enable row level security;
do $$
declare r text;
begin
    foreach r in array array['anon', 'authenticated'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('revoke all on farm.expenses from %I', r);
        end if;
    end loop;
end $$;
