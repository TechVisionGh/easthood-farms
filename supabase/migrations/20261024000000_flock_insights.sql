CREATE TABLE IF NOT EXISTS farm.flock_operations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    flock_id INT NOT NULL,
    record_date DATE NOT NULL,
    kind VARCHAR(24) NOT NULL CHECK (kind IN ('CLEANING','DISINFECTION','VISITOR','PEST_CONTROL','INSPECTION','BATCH_SOURCE','BATCH_DISPATCH')),
    reference VARCHAR(150) NOT NULL,
    note VARCHAR(500) NOT NULL,
    needs_action BOOLEAN NOT NULL DEFAULT FALSE,
    recorded_by INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_by INT NULL,
    resolved_at TIMESTAMPTZ NULL,
    resolution VARCHAR(500) NULL,
    FOREIGN KEY (flock_id) REFERENCES farm.flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (recorded_by) REFERENCES farm.employees(id) ON DELETE RESTRICT,
    FOREIGN KEY (resolved_by) REFERENCES farm.employees(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS farm.flock_targets (
    flock_id INT PRIMARY KEY,
    laying_rate DECIMAL(5,2) NULL CHECK (laying_rate BETWEEN 0 AND 100),
    feed_kg_per_crate DECIMAL(9,2) NULL CHECK (feed_kg_per_crate > 0),
    updated_by INT NOT NULL,
    FOREIGN KEY (flock_id) REFERENCES farm.flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (updated_by) REFERENCES farm.employees(id) ON DELETE RESTRICT
);
create index if not exists operations_flock_date on farm.flock_operations(flock_id,record_date);
alter table farm.flock_operations enable row level security;
alter table farm.flock_targets enable row level security;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on farm.flock_operations, farm.flock_targets from %I', r);
    end if;
  end loop;
end $$;
