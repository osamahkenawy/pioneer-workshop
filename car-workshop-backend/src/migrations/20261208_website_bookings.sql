-- ═══════════════════════════════════════════════════════════════════════
-- Website bookings (8 Dec 2026): pioneeruae.com books straight into
-- Appointments through /api/v1/bookings (docs/WEBSITE-BOOKING-API.md).
--
-- appointments.source        + 'website'
-- appointments.external_reference  the website's own booking id; unique per
--                            workshop, so a retried request never books twice
--                            (NULL for staff bookings — NULLs never collide)
-- appointments.branch_code   the website's branch id (abu-dhabi, dubai, …)
-- appointments.service_mode  drop_off (the customer brings the car) or pickup
-- appointments.pickup_emirate / pickup_address  where to collect the car
-- appointments.services_json the website's service codes and packages
--
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

-- source: add 'website' (keeps every existing value and the default)
SET @has := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'source'
               AND column_type LIKE '%''website''%');
SET @sql := IF(@has = 0,
  "ALTER TABLE appointments MODIFY source ENUM('call_centre','self_service','walk_in','app','website') DEFAULT 'call_centre'",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'external_reference');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN external_reference VARCHAR(100) NULL COMMENT 'The website''s booking reference (8 Dec 2026)' AFTER estimate_id",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'branch_code');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN branch_code VARCHAR(40) NULL COMMENT 'Website branch id (8 Dec 2026)' AFTER service_bay_id",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'service_mode');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN service_mode ENUM('drop_off','pickup') NOT NULL DEFAULT 'drop_off' COMMENT 'Customer brings the car, or Pioneer collects it (8 Dec 2026)' AFTER branch_code",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'pickup_emirate');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN pickup_emirate VARCHAR(30) NULL AFTER service_mode",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'pickup_address');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN pickup_address VARCHAR(300) NULL AFTER pickup_emirate",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'services_json');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN services_json JSON NULL COMMENT 'Website service codes and packages (8 Dec 2026)' AFTER service_category",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (SELECT COUNT(*) FROM information_schema.statistics
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND index_name = 'uq_appt_external_ref');
SET @sql := IF(@idx = 0,
  'ALTER TABLE appointments ADD UNIQUE KEY uq_appt_external_ref (workshop_id, external_reference)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
