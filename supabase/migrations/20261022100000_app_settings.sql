-- Settings the CEO can change from inside the app (Pay and Claim keys and the receiving number).
-- Secret values are stored encrypted (AES-GCM, key held only by the edge function) and are never
-- sent back to any client. Same lockdown as every other farm table: RLS on, nothing granted.

create table farm.app_settings (
    key         text primary key,
    value       text not null,
    is_secret   boolean not null default false,
    updated_by  integer references farm.employees (id) on delete set null,
    updated_at  timestamptz not null default now()
);

alter table farm.app_settings enable row level security;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        execute 'revoke all on farm.app_settings from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute 'revoke all on farm.app_settings from authenticated';
    end if;
end $$;
