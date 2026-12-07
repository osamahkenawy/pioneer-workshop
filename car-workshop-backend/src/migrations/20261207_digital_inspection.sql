-- ═══════════════════════════════════════════════════════════════════════
-- WS2 2A.4.1-2A.4.3 (7 Dec 2026): the digital vehicle inspection (DVI).
--
-- dvi_templates   the checklist, versioned. Editing a published template makes
--                 a new draft version; publishing it retires the old one. An
--                 inspection keeps the exact version it was done against.
-- dvi_inspections one per work order: the template version, who, the
--                 customer's expiring link.
-- dvi_results     one row per item (per position, e.g. each tyre): the measured
--                 value as well as the rating, the thresholds used, the
--                 recommendation and the customer's decision with when and how.
-- dvi_media       photos and videos per result (private files on the server).
-- dvi_uploads     resumable uploads in progress (chunks appended by offset).
-- Idempotent: CREATE TABLE IF NOT EXISTS.
-- ═══════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS dvi_templates (
  id INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  code VARCHAR(40) NOT NULL COMMENT 'Stable name across versions',
  version INT NOT NULL DEFAULT 1,
  name VARCHAR(150) NOT NULL,
  vehicle_types JSON NULL COMMENT 'Body types it applies to (lib/intake-rules.js VEHICLE_TYPES); empty = any',
  powertrains JSON NULL COMMENT 'petrol | diesel | hybrid | electric | other; empty = any',
  job_types JSON NULL COMMENT 'Job type keys it applies to; empty = any',
  sections JSON NOT NULL,
  status ENUM('draft','active','retired') NOT NULL DEFAULT 'draft',
  interim TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Generic placeholder until the WS1 standard (1A.2) arrives',
  change_note VARCHAR(500) NULL,
  created_by INT NULL,
  published_by INT NULL,
  published_at DATETIME NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dvi_tpl_version (workshop_id, code, version),
  KEY idx_dvi_tpl_status (workshop_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dvi_inspections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  work_order_id INT NOT NULL,
  vehicle_id INT NULL,
  template_id INT NOT NULL COMMENT 'The exact template version used',
  status ENUM('draft','completed') NOT NULL DEFAULT 'draft',
  vehicle_context JSON NULL COMMENT 'Body type, powertrain and job types the template was chosen by',
  odometer INT NULL,
  inspected_by INT NULL,
  completed_by INT NULL,
  completed_at DATETIME NULL,
  share_token VARCHAR(64) NULL,
  share_expires_at DATETIME NULL,
  shared_at DATETIME NULL,
  shared_via VARCHAR(20) NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dvi_wo (work_order_id),
  UNIQUE KEY uq_dvi_token (share_token),
  KEY idx_dvi_vehicle (workshop_id, vehicle_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dvi_results (
  id INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  inspection_id INT NOT NULL,
  item_key VARCHAR(60) NOT NULL,
  position VARCHAR(12) NOT NULL DEFAULT '' COMMENT 'e.g. FL / FR / RL / RR for a per-tyre item',
  section_title VARCHAR(120) NOT NULL,
  label VARCHAR(160) NOT NULL,
  check_type ENUM('condition','measurement','pass_fail','note') NOT NULL,
  mandatory TINYINT(1) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  unit VARCHAR(20) NULL,
  value_num DECIMAL(12,3) NULL COMMENT 'The measured value, kept for trends across visits',
  value_text VARCHAR(500) NULL,
  rating ENUM('green','amber','red','na') NULL,
  rule JSON NULL COMMENT 'The direction and thresholds the rating was set by',
  note VARCHAR(1000) NULL,
  recommendation VARCHAR(300) NULL,
  service_type VARCHAR(30) NULL,
  decision ENUM('pending','approved','declined') NULL COMMENT 'Only amber / red lines with a recommendation go to the customer',
  decided_at DATETIME NULL,
  decided_via VARCHAR(20) NULL COMMENT 'whatsapp | sms | email | link | in_person | phone',
  decided_by_name VARCHAR(150) NULL,
  decided_by_user INT NULL,
  added_to_report TINYINT(1) NOT NULL DEFAULT 0,
  reminder_id INT NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dvi_result (inspection_id, item_key, position),
  KEY idx_dvi_result_trend (workshop_id, item_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dvi_media (
  id INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  inspection_id INT NOT NULL,
  result_id INT NOT NULL,
  kind ENUM('photo','video') NOT NULL,
  file VARCHAR(200) NOT NULL,
  thumb_file VARCHAR(200) NULL,
  mime VARCHAR(60) NOT NULL,
  size INT NOT NULL,
  client_id VARCHAR(64) NOT NULL COMMENT 'Set by the tablet so a retried upload is not stored twice',
  uploaded_by INT NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dvi_media_client (inspection_id, client_id),
  KEY idx_dvi_media_result (result_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dvi_uploads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  inspection_id INT NOT NULL,
  result_id INT NOT NULL,
  client_id VARCHAR(64) NOT NULL,
  kind ENUM('photo','video') NOT NULL,
  mime VARCHAR(60) NOT NULL,
  size INT NOT NULL,
  received INT NOT NULL DEFAULT 0,
  part_file VARCHAR(200) NOT NULL,
  thumb_file VARCHAR(200) NULL,
  uploaded_by INT NULL,
  created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dvi_upload_client (inspection_id, client_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
