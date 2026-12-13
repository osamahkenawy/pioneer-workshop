-- ═══════════════════════════════════════════════════════════════════════
-- Real data (13 Dec 2026): the client's staff lists, labour codes and item
-- master (scripts/import-real-data/). Schema only; the import fills it.
--   · mechanics: branch_code + trade (MECHANIC, PAINTER, DENTER, …)
--   · hr_staff: staff with no login (cashier, security, driver, …), on the org chart as person_type 'staff'
--   · operations_master: the labour code's own fields (Act ID, minutes, price, …)
--   · parts_catalogue: the item master (Orbits ID, part number, descriptions, …)
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

-- Technicians: which branch, and their trade as the client writes it.
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'mechanics' AND column_name = 'branch_code');
SET @sql := IF(@col = 0, 'ALTER TABLE `mechanics` ADD COLUMN branch_code VARCHAR(30) NULL COMMENT ''abu-dhabi, dubai, sharjah, al-ain'' AFTER workshop_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'mechanics' AND column_name = 'trade');
SET @sql := IF(@col = 0, 'ALTER TABLE `mechanics` ADD COLUMN trade VARCHAR(60) NULL COMMENT ''MECHANIC, PAINTER, DENTER, ELECTRICIAN, TYRE TECHNICIAN'' AFTER specialty', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Staff with no login, for the org chart and attendance.
CREATE TABLE IF NOT EXISTS hr_staff (
  id           INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workshop_id  INT NOT NULL,
  full_name    VARCHAR(160) NOT NULL,
  job_title    VARCHAR(120) NULL,
  department   VARCHAR(60)  NULL,
  branch_code  VARCHAR(30)  NULL,
  phone        VARCHAR(50)  NULL,
  is_active    TINYINT(1) NOT NULL DEFAULT 1,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_staff_name (workshop_id, full_name, branch_code),
  KEY idx_staff_ws (workshop_id, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE hr_positions  MODIFY person_type ENUM('user','mechanic','staff') NULL;
ALTER TABLE hr_attendance MODIFY person_type ENUM('user','mechanic','staff') NOT NULL;
ALTER TABLE hr_transfers  MODIFY person_type ENUM('user','mechanic','staff') NOT NULL;

-- Labour codes: the client's fields. `code` stays unique per workshop, so it
-- carries the model (TOYOTA-CAMRY-M00001); act_id is the code people use.
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'act_id');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN act_id VARCHAR(20) NULL COMMENT ''Act ID as on the labour list, e.g. M00001'' AFTER code', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'vehicle_type');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN vehicle_type VARCHAR(60) NULL AFTER vehicle_model', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'division');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN division VARCHAR(60) NULL AFTER category', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'vehicle_system');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN vehicle_system VARCHAR(80) NULL AFTER division', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'repair_group');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN repair_group VARCHAR(80) NULL AFTER vehicle_system', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'bill_type');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN bill_type VARCHAR(20) NULL COMMENT ''Variable or Fixed'' AFTER repair_group', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'std_minutes');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN std_minutes INT NULL AFTER standard_hours', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'price_aed');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN price_aed DECIMAL(10,2) NULL COMMENT ''The job price on the labour list (excl. VAT)'' AFTER std_minutes', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'needs_review');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN needs_review TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''TO BE EDITED on the list, or no minutes/price'' AFTER price_aed', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
SET @col := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'operations_master' AND column_name = 'source');
SET @sql := IF(@col = 0, 'ALTER TABLE `operations_master` ADD COLUMN source VARCHAR(60) NULL COMMENT ''Where the row came from, e.g. LABOR CODE.xlsx'' AFTER needs_review', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- The item master.
CREATE TABLE IF NOT EXISTS parts_catalogue (
  id               INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workshop_id      INT NOT NULL,
  orbits_id        VARCHAR(20)  NOT NULL,
  part_number      VARCHAR(60)  NULL,
  short_desc       VARCHAR(120) NULL,
  long_desc        VARCHAR(255) NULL,
  vehicle_make     VARCHAR(40)  NULL,
  vehicle_model    VARCHAR(40)  NULL COMMENT 'Veh. Brand on the list (Camry, Altima, …)',
  vehicle_system   VARCHAR(60)  NULL,
  repair_group     VARCHAR(60)  NULL,
  item_type        VARCHAR(30)  NULL COMMENT 'Genuine, After Market, OEM Product, Others',
  oem              VARCHAR(30)  NULL,
  oem_brand        VARCHAR(30)  NULL,
  supplier         VARCHAR(10)  NULL,
  origin           VARCHAR(40)  NULL,
  warranty         VARCHAR(5)   NULL,
  model_from       SMALLINT NULL,
  model_to         SMALLINT NULL,
  package_code     VARCHAR(60)  NULL,
  purchase_unit    VARCHAR(10)  NULL,
  unit_factor      DECIMAL(10,3) NULL,
  stock_unit       VARCHAR(10)  NULL,
  stock_type       VARCHAR(20)  NULL COMMENT 'Stock Item or Non Stock Item',
  stock_account    VARCHAR(10)  NULL,
  consumption_account VARCHAR(10) NULL,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_orbits (workshop_id, orbits_id),
  KEY idx_part_number (workshop_id, part_number),
  KEY idx_make_model (workshop_id, vehicle_make, vehicle_model),
  FULLTEXT KEY ft_parts (part_number, short_desc, long_desc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

