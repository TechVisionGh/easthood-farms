-- Eggs collected per flock, split by grade, for the production rate.
alter table farm.flock_requests add column if not exists eggs_large numeric(12, 2) not null default 0;
alter table farm.flock_requests add column if not exists eggs_medium numeric(12, 2) not null default 0;
alter table farm.flock_requests add column if not exists eggs_small numeric(12, 2) not null default 0;
alter table farm.flock_requests add column if not exists eggs_cracked numeric(12, 2) not null default 0;
