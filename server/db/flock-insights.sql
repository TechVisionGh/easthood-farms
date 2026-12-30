CREATE TABLE IF NOT EXISTS flock_operations (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id INT NOT NULL,
    record_date DATE NOT NULL,
    kind VARCHAR(24) NOT NULL CHECK (kind IN ('CLEANING','DISINFECTION','VISITOR','PEST_CONTROL','INSPECTION','BATCH_SOURCE','BATCH_DISPATCH')),
    reference VARCHAR(150) NOT NULL,
    note VARCHAR(500) NOT NULL,
    needs_action BOOLEAN NOT NULL DEFAULT FALSE,
    recorded_by INT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    resolved_by INT NULL,
    resolved_at DATETIME(3) NULL,
    resolution VARCHAR(500) NULL,
    KEY operations_flock_date (flock_id,record_date),
    FOREIGN KEY (flock_id) REFERENCES flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (recorded_by) REFERENCES employees(id) ON DELETE RESTRICT,
    FOREIGN KEY (resolved_by) REFERENCES employees(id) ON DELETE RESTRICT
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS flock_targets (
    flock_id INT PRIMARY KEY,
    laying_rate DECIMAL(5,2) NULL CHECK (laying_rate BETWEEN 0 AND 100),
    feed_kg_per_crate DECIMAL(9,2) NULL CHECK (feed_kg_per_crate > 0),
    updated_by INT NOT NULL,
    FOREIGN KEY (flock_id) REFERENCES flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (updated_by) REFERENCES employees(id) ON DELETE RESTRICT
) ENGINE=InnoDB;
