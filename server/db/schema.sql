-- Eastward Farms database, MySQL/MariaDB.
-- Ported from the Postgres schema. The whole database belongs to the app; it connects as one MySQL
-- user and the database is never exposed to the internet, so there is no row-level security to port.
-- Tables are unqualified here; the Postgres code's "farm." prefix is stripped by the db layer.
-- Money is decimal(12,2). Times are datetime(3) in UTC (the app sets the session time zone to +00:00).
-- Case-insensitive unique names use the default utf8mb4_unicode_ci collation.
-- "One open ... at a time" uses a generated marker column that is NULL unless the row is open,
-- because MySQL allows many NULLs in a unique index but has no partial indexes.

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS flock_operations, flock_targets, environment_entries, feed_entries, health_events, weight_entries, flock_movements, flock_requests, flocks, stock_movements, stock_requests, products,
  expenses, password_resets, app_settings, unmatched_provider_payments, webhook_deliveries, payments,
  sale_items, sales, audit_events, location_pings, work_sessions, location_consents, kyc_profiles,
  api_tokens, employees;
SET FOREIGN_KEY_CHECKS = 1;

-- ------------------------------------------------------------------ staff

CREATE TABLE employees (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    username      VARCHAR(150) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(16) NOT NULL,
    full_name     VARCHAR(150) NOT NULL DEFAULT '',
    employee_code VARCHAR(60) UNIQUE,
    phone         VARCHAR(40) NOT NULL DEFAULT '',
    branch        VARCHAR(120) NOT NULL DEFAULT '',
    reports_to    INT NULL,
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY employees_username_lower (username),
    CONSTRAINT employees_role_check CHECK (role IN ('DEVELOPER', 'CEO', 'MANAGER', 'CASHIER')),
    -- "only cashiers report to a manager" is enforced in the app (createStaff); MariaDB forbids a CHECK
    -- on a column that also has ON DELETE SET NULL, so it is not repeated here.
    CONSTRAINT employees_reports_to_fk FOREIGN KEY (reports_to) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE api_tokens (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    employee_id  INT NOT NULL,
    key_hash     VARCHAR(64) NOT NULL UNIQUE,
    device_name  VARCHAR(120) NOT NULL DEFAULT '',
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    last_used_at DATETIME(3) NULL,
    expires_at   DATETIME(3) NOT NULL,
    revoked_at   DATETIME(3) NULL,
    KEY api_tokens_employee (employee_id, revoked_at),
    CONSTRAINT api_tokens_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ KYC, consent, shifts, location

CREATE TABLE kyc_profiles (
    id                      INT AUTO_INCREMENT PRIMARY KEY,
    employee_id             INT NOT NULL UNIQUE,
    status                  VARCHAR(16) NOT NULL DEFAULT 'NOT_SUBMITTED',
    legal_name              VARCHAR(150) NOT NULL DEFAULT '',
    date_of_birth           DATE NULL,
    residential_address     VARCHAR(255) NOT NULL DEFAULT '',
    emergency_contact_name  VARCHAR(150) NOT NULL DEFAULT '',
    emergency_contact_phone VARCHAR(40) NOT NULL DEFAULT '',
    id_type                 VARCHAR(40) NOT NULL DEFAULT 'Ghana Card',
    id_number_encrypted     TEXT NOT NULL DEFAULT '',
    id_number_last4         VARCHAR(8) NOT NULL DEFAULT '',
    id_front_path           VARCHAR(255) NOT NULL DEFAULT '',
    selfie_path             VARCHAR(255) NOT NULL DEFAULT '',
    submitted_at            DATETIME(3) NULL,
    reviewed_by             INT NULL,
    reviewed_at             DATETIME(3) NULL,
    review_note             VARCHAR(300) NOT NULL DEFAULT '',
    CONSTRAINT kyc_status_check CHECK (status IN ('NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED')),
    CONSTRAINT kyc_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
    CONSTRAINT kyc_reviewer_fk FOREIGN KEY (reviewed_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE location_consents (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    employee_id  INT NOT NULL UNIQUE,
    granted      BOOLEAN NOT NULL DEFAULT FALSE,
    granted_at   DATETIME(3) NULL,
    revoked_at   DATETIME(3) NULL,
    text_version VARCHAR(40) NOT NULL DEFAULT '',
    CONSTRAINT consent_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE work_sessions (
    id                  INT AUTO_INCREMENT PRIMARY KEY,
    employee_id         INT NOT NULL,
    clock_in_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    clock_out_at        DATETIME(3) NULL,
    clock_in_latitude   DECIMAL(9, 6) NULL,
    clock_in_longitude  DECIMAL(9, 6) NULL,
    clock_out_latitude  DECIMAL(9, 6) NULL,
    clock_out_longitude DECIMAL(9, 6) NULL,
    -- NULL once clocked out, so at most one open session per employee.
    open_employee       INT GENERATED ALWAYS AS (IF(clock_out_at IS NULL, employee_id, NULL)) STORED,
    UNIQUE KEY one_open_work_session_per_employee (open_employee),
    CONSTRAINT work_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE location_pings (
    id              BIGINT AUTO_INCREMENT PRIMARY KEY,
    employee_id     INT NOT NULL,
    work_session_id INT NULL,
    kind            VARCHAR(24) NOT NULL DEFAULT 'POSITION',
    latitude        DECIMAL(9, 6) NULL,
    longitude       DECIMAL(9, 6) NULL,
    accuracy_m      DOUBLE NULL,
    recorded_at     DATETIME(3) NOT NULL,
    received_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ip_address      VARCHAR(64) NULL,
    KEY location_pings_employee_received (employee_id, received_at),
    CONSTRAINT ping_kind_check CHECK (kind IN ('POSITION', 'PERMISSION_GRANTED', 'PERMISSION_DENIED', 'POSITION_UNAVAILABLE')),
    CONSTRAINT ping_lat_check CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
    CONSTRAINT ping_lng_check CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
    CONSTRAINT ping_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
    CONSTRAINT ping_session_fk FOREIGN KEY (work_session_id) REFERENCES work_sessions (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ audit (append only)

CREATE TABLE audit_events (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    actor_id    INT NULL,
    action      VARCHAR(80) NOT NULL,
    target_type VARCHAR(80) NOT NULL DEFAULT '',
    target_id   VARCHAR(80) NOT NULL DEFAULT '',
    detail      JSON NOT NULL,
    ip_address  VARCHAR(64) NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY audit_events_action_time (action, created_at),
    CONSTRAINT audit_actor_fk FOREIGN KEY (actor_id) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ products (referenced by sales items and the stock ledger)

CREATE TABLE products (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    name        VARCHAR(80) NOT NULL,
    unit        VARCHAR(20) NOT NULL DEFAULT 'each',
    price       DECIMAL(12, 2) NOT NULL,
    low_level   DECIMAL(12, 2) NOT NULL DEFAULT 0,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_by  INT NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY products_name_unique (name),
    CONSTRAINT product_price_check CHECK (price > 0),
    CONSTRAINT product_low_check CHECK (low_level >= 0),
    CONSTRAINT product_creator_fk FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ sales and payments

CREATE TABLE sales (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    reference       VARCHAR(40) NOT NULL UNIQUE,
    cashier_id      INT NOT NULL,
    work_session_id INT NOT NULL,
    branch          VARCHAR(120) NOT NULL DEFAULT '',
    customer_name   VARCHAR(150) NOT NULL DEFAULT '',
    customer_phone  VARCHAR(40) NOT NULL DEFAULT '',
    total_amount    DECIMAL(12, 2) NOT NULL,
    status          VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    is_credit       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    completed_at    DATETIME(3) NULL,
    KEY sales_session (work_session_id),
    KEY sales_cashier (cashier_id),
    KEY sales_credit_open (status, created_at),
    CONSTRAINT sale_total_positive CHECK (total_amount > 0),
    CONSTRAINT sale_status_check CHECK (status IN ('OPEN', 'CREDIT', 'PAID', 'CANCELLED')),
    CONSTRAINT sale_cashier_fk FOREIGN KEY (cashier_id) REFERENCES employees (id) ON DELETE RESTRICT,
    CONSTRAINT sale_session_fk FOREIGN KEY (work_session_id) REFERENCES work_sessions (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE sale_items (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    sale_id     INT NOT NULL,
    product_id  INT NULL,
    description VARCHAR(160) NOT NULL,
    quantity    DECIMAL(12, 2) NOT NULL,
    unit_price  DECIMAL(12, 2) NOT NULL,
    KEY sale_items_sale (sale_id),
    CONSTRAINT item_qty_check CHECK (quantity > 0),
    CONSTRAINT item_price_check CHECK (unit_price > 0),
    CONSTRAINT item_sale_fk FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE CASCADE,
    CONSTRAINT item_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE payments (
    id                      INT AUTO_INCREMENT PRIMARY KEY,
    reference               VARCHAR(40) NOT NULL UNIQUE,
    sale_id                 INT NOT NULL,
    method                  VARCHAR(16) NOT NULL,
    status                  VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    recorded_by             INT NOT NULL,
    amount                  DECIMAL(12, 2) NOT NULL,
    amount_tendered         DECIMAL(12, 2) NULL,
    change_given            DECIMAL(12, 2) NOT NULL DEFAULT 0,
    provider_reference_code VARCHAR(64) NULL UNIQUE,
    provider_payment_id     VARCHAR(80) NULL UNIQUE,
    provider_transaction_id VARCHAR(40) NULL UNIQUE,
    network                 VARCHAR(32) NOT NULL DEFAULT '',
    payer_name              VARCHAR(120) NOT NULL DEFAULT '',
    balance_verified        BOOLEAN NULL,
    expires_at              DATETIME(3) NULL,
    failure_reason          VARCHAR(200) NOT NULL DEFAULT '',
    created_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    confirmed_at            DATETIME(3) NULL,
    KEY payments_sale (sale_id),
    CONSTRAINT payment_amount_positive CHECK (amount > 0),
    CONSTRAINT payment_method_check CHECK (method IN ('CASH', 'MOMO_REFERENCE', 'MOMO_CLAIM')),
    CONSTRAINT payment_status_check CHECK (status IN ('PENDING', 'SUCCESSFUL', 'FAILED', 'EXPIRED', 'CANCELLED', 'REVERSED')),
    CONSTRAINT payment_sale_fk FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE RESTRICT,
    CONSTRAINT payment_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ Pay and Claim bookkeeping

CREATE TABLE webhook_deliveries (
    id                  INT AUTO_INCREMENT PRIMARY KEY,
    delivery_id         VARCHAR(120) NOT NULL UNIQUE,
    event               VARCHAR(60) NOT NULL,
    provider_payment_id VARCHAR(80) NOT NULL DEFAULT '',
    payload             JSON NOT NULL,
    outcome             VARCHAR(60) NOT NULL DEFAULT '',
    received_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB;

CREATE TABLE unmatched_provider_payments (
    id                  INT AUTO_INCREMENT PRIMARY KEY,
    provider_payment_id VARCHAR(80) NOT NULL UNIQUE,
    reason              VARCHAR(24) NOT NULL,
    transaction_id      VARCHAR(40) NOT NULL DEFAULT '',
    network             VARCHAR(32) NOT NULL DEFAULT '',
    amount              DECIMAL(12, 2) NULL,
    payer_name          VARCHAR(120) NOT NULL DEFAULT '',
    reference_code      VARCHAR(40) NOT NULL DEFAULT '',
    raw                 JSON NOT NULL,
    created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    resolved            BOOLEAN NOT NULL DEFAULT FALSE,
    resolution_note     VARCHAR(300) NOT NULL DEFAULT '',
    CONSTRAINT unmatched_reason_check CHECK (reason IN
        ('RECEIVED_NO_CODE', 'REFERENCE_MISMATCH', 'HELD', 'AMOUNT_MISMATCH', 'LATE_CREDIT'))
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ app settings (CEO/developer)

CREATE TABLE app_settings (
    `key`       VARCHAR(80) PRIMARY KEY,
    value       TEXT NOT NULL,
    is_secret   BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by  INT NULL,
    updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT settings_updater_fk FOREIGN KEY (updated_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ password resets

CREATE TABLE password_resets (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    status      VARCHAR(16) NOT NULL DEFAULT 'REQUESTED',
    code_hash   VARCHAR(64) NOT NULL DEFAULT '',
    attempts    INT NOT NULL DEFAULT 0,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    decided_at  DATETIME(3) NULL,
    decided_by  INT NULL,
    expires_at  DATETIME(3) NULL,
    -- NULL unless the request is still open, so at most one open request per person.
    open_employee INT GENERATED ALWAYS AS (IF(status IN ('REQUESTED', 'APPROVED'), employee_id, NULL)) STORED,
    UNIQUE KEY password_resets_one_open (open_employee),
    KEY password_resets_recent (employee_id, created_at),
    CONSTRAINT reset_status_check CHECK (status IN ('REQUESTED', 'APPROVED', 'USED', 'DENIED', 'EXPIRED')),
    CONSTRAINT reset_employee_fk FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE CASCADE,
    CONSTRAINT reset_decider_fk FOREIGN KEY (decided_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ stock control (products are defined above)

CREATE TABLE stock_requests (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    product_id    INT NOT NULL,
    kind          VARCHAR(16) NOT NULL,
    quantity      DECIMAL(12, 2) NOT NULL,
    note          VARCHAR(300) NOT NULL DEFAULT '',
    status        VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    submitted_by  INT NOT NULL,
    submitted_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    decided_by    INT NULL,
    decided_at    DATETIME(3) NULL,
    decision_note VARCHAR(300) NOT NULL DEFAULT '',
    approved_quantity DECIMAL(12, 2) NULL,
    record_date   DATE NOT NULL DEFAULT (CURDATE()),
    KEY stock_requests_status (status, submitted_at),
    CONSTRAINT stock_req_kind_check CHECK (kind IN ('RECEIVE', 'WRITE_OFF')),
    CONSTRAINT stock_req_qty_check CHECK (quantity > 0),
    CONSTRAINT stock_req_status_check CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    CONSTRAINT stock_req_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
    CONSTRAINT stock_req_submitter_fk FOREIGN KEY (submitted_by) REFERENCES employees (id) ON DELETE RESTRICT,
    CONSTRAINT stock_req_decider_fk FOREIGN KEY (decided_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE stock_movements (
    id             BIGINT AUTO_INCREMENT PRIMARY KEY,
    product_id     INT NOT NULL,
    delta          DECIMAL(12, 2) NOT NULL,
    reason         VARCHAR(20) NOT NULL,
    request_id     INT NULL,
    sale_id        INT NULL,
    actor_id       INT NULL,
    note           VARCHAR(300) NOT NULL DEFAULT '',
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    effective_date DATE NOT NULL DEFAULT (CURDATE()),
    KEY stock_movements_product (product_id, created_at),
    KEY stock_movements_date (effective_date),
    CONSTRAINT movement_delta_check CHECK (delta <> 0),
    CONSTRAINT movement_reason_check CHECK (reason IN ('RECEIVED', 'WRITE_OFF', 'SALE', 'SALE_CANCELLED')),
    CONSTRAINT movement_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
    CONSTRAINT movement_request_fk FOREIGN KEY (request_id) REFERENCES stock_requests (id) ON DELETE RESTRICT,
    CONSTRAINT movement_sale_fk FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE RESTRICT,
    CONSTRAINT movement_actor_fk FOREIGN KEY (actor_id) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ expenses

CREATE TABLE expenses (
    id           INT AUTO_INCREMENT PRIMARY KEY,
    expense_date DATE NOT NULL,
    category     VARCHAR(60) NOT NULL,
    item         VARCHAR(80) NOT NULL DEFAULT '',
    description  VARCHAR(300) NOT NULL DEFAULT '',
    quantity     DECIMAL(12, 2) NULL,
    amount       DECIMAL(12, 2) NOT NULL,
    payee        VARCHAR(120) NOT NULL DEFAULT '',
    recorded_by  INT NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    voided_at    DATETIME(3) NULL,
    voided_by    INT NULL,
    void_reason  VARCHAR(300) NOT NULL DEFAULT '',
    KEY expenses_date (expense_date),
    CONSTRAINT expense_amount_check CHECK (amount > 0),
    CONSTRAINT expense_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT,
    CONSTRAINT expense_voider_fk FOREIGN KEY (voided_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ flocks (birds)

CREATE TABLE flocks (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    name        VARCHAR(60) NOT NULL UNIQUE,
    breed       VARCHAR(60) NOT NULL DEFAULT '',
    placed_date DATE NOT NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    removed_at  DATETIME(3) NULL,
    removed_name VARCHAR(60) NULL,
    removed_reason VARCHAR(300) NULL,
    removed_by INT NULL,
    created_by  INT NOT NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT flock_creator_fk FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE flock_requests (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    flock_id      INT NOT NULL,
    record_date   DATE NOT NULL,
    deaths        INT NOT NULL DEFAULT 0,
    culled        INT NOT NULL DEFAULT 0,
    sold          INT NOT NULL DEFAULT 0,
    added         INT NOT NULL DEFAULT 0,
    eggs          DECIMAL(12, 2) NOT NULL DEFAULT 0,
    eggs_large    DECIMAL(12, 2) NOT NULL DEFAULT 0,
    eggs_medium   DECIMAL(12, 2) NOT NULL DEFAULT 0,
    eggs_small    DECIMAL(12, 2) NOT NULL DEFAULT 0,
    eggs_cracked  DECIMAL(12, 2) NOT NULL DEFAULT 0,
    cause         VARCHAR(80) NOT NULL DEFAULT '',
    note          VARCHAR(300) NOT NULL DEFAULT '',
    status        VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    submitted_by  INT NOT NULL,
    submitted_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    decided_by    INT NULL,
    decided_at    DATETIME(3) NULL,
    decision_note VARCHAR(300) NOT NULL DEFAULT '',
    -- NULL unless the record is still live, so one live record per flock per day.
    open_flock    INT GENERATED ALWAYS AS (IF(status IN ('PENDING', 'APPROVED'), flock_id, NULL)) STORED,
    UNIQUE KEY flock_requests_one_per_day (open_flock, record_date),
    CONSTRAINT flock_req_counts CHECK (deaths >= 0 AND culled >= 0 AND sold >= 0 AND added >= 0 AND eggs >= 0),
    CONSTRAINT flock_req_status_check CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    CONSTRAINT flock_req_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
    CONSTRAINT flock_req_submitter_fk FOREIGN KEY (submitted_by) REFERENCES employees (id) ON DELETE RESTRICT,
    CONSTRAINT flock_req_decider_fk FOREIGN KEY (decided_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE flock_movements (
    id             BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id       INT NOT NULL,
    delta          INT NOT NULL,
    reason         VARCHAR(16) NOT NULL,
    effective_date DATE NOT NULL,
    request_id     INT NULL,
    actor_id       INT NOT NULL,
    cause          VARCHAR(80) NOT NULL DEFAULT '',
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY flock_movements_flock (flock_id, effective_date),
    CONSTRAINT flock_mv_delta_check CHECK (delta <> 0),
    CONSTRAINT flock_mv_reason_check CHECK (reason IN ('PLACED', 'ADDED', 'DEATH', 'CULL', 'SOLD')),
    CONSTRAINT flock_mv_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
    CONSTRAINT flock_mv_request_fk FOREIGN KEY (request_id) REFERENCES flock_requests (id) ON DELETE RESTRICT,
    CONSTRAINT flock_mv_actor_fk FOREIGN KEY (actor_id) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ feed (consumption per flock, for FCR)

CREATE TABLE feed_entries (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id     INT NOT NULL,
    record_date  DATE NOT NULL,
    kg           DECIMAL(12, 2) NOT NULL,
    cost         DECIMAL(12, 2) NOT NULL DEFAULT 0,
    note         VARCHAR(200) NOT NULL DEFAULT '',
    recorded_by  INT NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY feed_entries_flock (flock_id, record_date),
    CONSTRAINT feed_kg_check CHECK (kg > 0),
    CONSTRAINT feed_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
    CONSTRAINT feed_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ vaccination and health events

CREATE TABLE health_events (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id     INT NOT NULL,
    record_date  DATE NOT NULL,
    kind         VARCHAR(16) NOT NULL,
    name         VARCHAR(120) NOT NULL DEFAULT '',
    cost         DECIMAL(12, 2) NOT NULL DEFAULT 0,
    next_due     DATE NULL,
    note         VARCHAR(300) NOT NULL DEFAULT '',
    recorded_by  INT NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY health_events_flock (flock_id, record_date),
    CONSTRAINT health_kind_check CHECK (kind IN ('VACCINE', 'TREATMENT', 'CHECK', 'OTHER')),
    CONSTRAINT health_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
    CONSTRAINT health_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ weight and growth

CREATE TABLE weight_entries (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id     INT NOT NULL,
    record_date  DATE NOT NULL,
    grams        INT NOT NULL,
    sample       INT NOT NULL DEFAULT 1,
    note         VARCHAR(200) NOT NULL DEFAULT '',
    recorded_by  INT NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY weight_entries_flock (flock_id, record_date),
    CONSTRAINT weight_grams_check CHECK (grams > 0),
    CONSTRAINT weight_sample_check CHECK (sample > 0),
    CONSTRAINT weight_flock_fk FOREIGN KEY (flock_id) REFERENCES flocks (id) ON DELETE RESTRICT,
    CONSTRAINT weight_recorder_fk FOREIGN KEY (recorded_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ------------------------------------------------------------------ append-only ledgers and audit

-- MySQL has no statement TRUNCATE trigger; the app never truncates and the DB user is the app's own.
DROP TRIGGER IF EXISTS audit_events_no_update;
DROP TRIGGER IF EXISTS audit_events_no_delete;
DROP TRIGGER IF EXISTS stock_movements_no_update;
DROP TRIGGER IF EXISTS stock_movements_no_delete;
DROP TRIGGER IF EXISTS flock_movements_no_update;
DROP TRIGGER IF EXISTS flock_movements_no_delete;

CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Audit events cannot be modified or deleted.';
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Audit events cannot be modified or deleted.';
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The stock ledger cannot be changed or deleted.';
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The stock ledger cannot be changed or deleted.';
CREATE TRIGGER flock_movements_no_update BEFORE UPDATE ON flock_movements FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The flock ledger cannot be changed or deleted.';
CREATE TRIGGER flock_movements_no_delete BEFORE DELETE ON flock_movements FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The flock ledger cannot be changed or deleted.';

-- Daily water and house conditions.
CREATE TABLE IF NOT EXISTS environment_entries (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    flock_id INT NOT NULL,
    record_date DATE NOT NULL,
    water_l DECIMAL(12,2) NOT NULL,
    temperature_c DECIMAL(5,2) NULL,
    humidity_pct DECIMAL(5,2) NULL,
    note VARCHAR(300) NOT NULL DEFAULT '',
    recorded_by INT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY environment_flock_day (flock_id, record_date),
    CHECK (water_l >= 0),
    CHECK (temperature_c BETWEEN -20 AND 70),
    CHECK (humidity_pct BETWEEN 0 AND 100),
    FOREIGN KEY (flock_id) REFERENCES flocks(id) ON DELETE RESTRICT,
    FOREIGN KEY (recorded_by) REFERENCES employees(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Biosecurity, lot traceability and owner-defined benchmarks.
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
