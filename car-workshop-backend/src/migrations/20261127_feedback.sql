-- ═══════════════════════════════════════════════════════════════════════
-- Client feedback (27 Nov 2026), after the demo.
--
-- Point 3:  an entity's fleet is looked after by one Service Advisor
--           (customer_entities.advisor_user_id); its work orders go to them.
-- Point 14: the people at an entity an estimate can go to
--           (customer_entity_contacts), several at once.
-- Point 4:  internal customers: the work order is assigned to a Service
--           Advisor (work_orders.service_advisor_id), who confirms the
--           vehicle is received (work_orders.vehicle_received_*) before the
--           Inspection job card opens.
-- Point 5:  the Inspection job card becomes the Main job card
--           (job_cards.converted_*), or the job stops at the inspection
--           (job_cards.stopped_at_inspection_*).
-- Point 7:  the technical inspection's method: test drive, on the jack or
--           both (technical_inspections.inspection_method).
-- Point 15: the customer accepts the terms and conditions with their
--           decision on every job (service_estimates.terms_accepted_*).
-- Point 20: the invoice goes to the customer for approval
--           (invoices.approval_token, customer_approved_*); the gate pass is
--           issued by the Service Advisor (gate_passes.issued_*, status
--           'pending') and released by the Security Guard (status
--           'released'). Two new roles: Quality Analyst and Security Guard.
--
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

-- ── Point 3: the entity's Service Advisor ─────────────────────────────
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'customer_entities' AND column_name = 'advisor_user_id');
SET @sql := IF(@col = 0,
  "ALTER TABLE customer_entities ADD COLUMN advisor_user_id INT NULL COMMENT 'The Service Advisor who looks after this entity''s fleet' AFTER name",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── Point 14: the people at an entity ─────────────────────────────────
CREATE TABLE IF NOT EXISTS customer_entity_contacts (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  entity_id   INT NOT NULL,
  name        VARCHAR(150) NOT NULL,
  job_title   VARCHAR(100) NULL,
  email       VARCHAR(255) NULL,
  phone       VARCHAR(50) NULL,
  is_active   TINYINT(1) NOT NULL DEFAULT 1,
  created_by  INT NULL,
  created_at  TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_entity_contacts (workshop_id, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Point 4: the work order's Service Advisor and the vehicle's arrival ──
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'work_orders' AND column_name = 'service_advisor_id');
SET @sql := IF(@col = 0,
  "ALTER TABLE work_orders ADD COLUMN service_advisor_id INT NULL COMMENT 'The Service Advisor in charge of the job' AFTER mechanic_id",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'work_orders' AND column_name = 'vehicle_received_at');
SET @sql := IF(@col = 0,
  "ALTER TABLE work_orders ADD COLUMN vehicle_received_at DATETIME NULL COMMENT 'The vehicle is at the workshop (confirmed by the Service Advisor)' AFTER service_advisor_id, ADD COLUMN vehicle_received_by INT NULL AFTER vehicle_received_at",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (SELECT COUNT(*) FROM information_schema.statistics
             WHERE table_schema = DATABASE() AND table_name = 'work_orders' AND index_name = 'idx_wo_advisor');
SET @sql := IF(@idx = 0, 'ALTER TABLE work_orders ADD KEY idx_wo_advisor (workshop_id, service_advisor_id)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Jobs already under way: their vehicle is at the workshop (a job card is
-- open, or the job is done), so the new "received" check reads true for them.
UPDATE work_orders wo
   SET wo.vehicle_received_at = COALESCE(
         (SELECT MIN(jc.created_at) FROM job_cards jc WHERE jc.work_order_id = wo.id), wo.created_at)
 WHERE wo.vehicle_received_at IS NULL
   AND (wo.status IN ('completed', 'cancelled', 'in_progress', 'inspection', 'ready_for_pickup')
        OR EXISTS (SELECT 1 FROM job_cards jx WHERE jx.work_order_id = wo.id));

-- ── Point 5: Inspection job card → Main job card, or stop at inspection ──
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'job_cards' AND column_name = 'converted_at');
SET @sql := IF(@col = 0,
  "ALTER TABLE job_cards ADD COLUMN converted_at DATETIME NULL COMMENT 'Inspection job card converted to the Main job card' AFTER wip_closed_at, ADD COLUMN converted_by INT NULL AFTER converted_at, ADD COLUMN stopped_at_inspection_at DATETIME NULL COMMENT 'The job stopped at the inspection job card' AFTER converted_by, ADD COLUMN stopped_at_inspection_by INT NULL AFTER stopped_at_inspection_at, ADD COLUMN stopped_reason VARCHAR(500) NULL AFTER stopped_at_inspection_by",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- A job past the inspection — an estimate raised on it, the customer's
-- approval, or work started — is on its Main job card.
UPDATE job_cards jc
  JOIN work_orders wo ON wo.id = jc.work_order_id
   SET jc.converted_at = COALESCE(wo.customer_approved_at, wo.estimate_approved_at, jc.started_at, jc.created_at),
       jc.title = IF(jc.title IN ('Inspection job card', 'Main job card'), 'Main job card', jc.title)
 WHERE jc.parent_job_card_id IS NULL
   AND jc.converted_at IS NULL
   AND (wo.customer_approved_at IS NOT NULL OR wo.estimate_approved_at IS NOT NULL
        OR jc.status NOT IN ('open', 'cancelled')
        OR EXISTS (SELECT 1 FROM service_estimates se
                    WHERE (se.intake_work_order_id = wo.id OR se.work_order_id = wo.id)
                      AND se.status NOT IN ('rejected', 'expired')));

-- ── Point 7: how the technical inspection was done ─────────────────────
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'technical_inspections' AND column_name = 'inspection_method');
SET @sql := IF(@col = 0,
  "ALTER TABLE technical_inspections ADD COLUMN inspection_method ENUM('test_drive','on_jack','both') NULL COMMENT 'Test drive, on the jack, or both' AFTER status",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── Point 15: terms and conditions accepted with the decision ──────────
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'service_estimates' AND column_name = 'terms_accepted_at');
SET @sql := IF(@col = 0,
  "ALTER TABLE service_estimates ADD COLUMN terms_accepted_at DATETIME NULL COMMENT 'The customer accepted the terms and conditions' AFTER customer_notes, ADD COLUMN terms_accepted_name VARCHAR(150) NULL AFTER terms_accepted_at",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── Point 20: the customer approves the invoice ────────────────────────
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'invoices' AND column_name = 'approval_token');
SET @sql := IF(@col = 0,
  "ALTER TABLE invoices ADD COLUMN approval_token VARCHAR(64) NULL AFTER notes, ADD COLUMN sent_for_approval_at DATETIME NULL AFTER approval_token, ADD COLUMN customer_approved_at DATETIME NULL AFTER sent_for_approval_at, ADD COLUMN customer_approved_name VARCHAR(150) NULL AFTER customer_approved_at, ADD COLUMN customer_approval_channel VARCHAR(20) NULL AFTER customer_approved_name, ADD UNIQUE KEY uq_invoice_approval_token (approval_token)",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── Point 20: the gate pass is issued, then released at the gate ───────
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'gate_passes' AND column_name = 'issued_by');
SET @sql := IF(@col = 0,
  "ALTER TABLE gate_passes ADD COLUMN issued_by INT NULL COMMENT 'The Service Advisor who issued it' AFTER customer_signature, ADD COLUMN issued_at DATETIME NULL AFTER issued_by",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Gate passes from before: issued and released in one step by the advisor.
UPDATE gate_passes SET issued_by = released_by, issued_at = COALESCE(released_at, created_at)
 WHERE issued_at IS NULL;

-- ── Point 20: the Quality Analyst and the Security Guard ───────────────
-- For the workshops that have the staff roles (seed-roles.js). capabilities
-- NULL: the role holds its defaults (lib/roles.js CAPABILITIES).
INSERT INTO roles (workshop_id, name, name_ar, slug, description, modules, capabilities, is_system, is_active)
SELECT w.id, 'Quality Analyst', 'محلل الجودة', 'quality_analyst',
       'Passes or fails the vehicle at the quality check, with the test drive.',
       JSON_ARRAY('dashboard', 'notifications', 'work-orders', 'job-cards', 'service-status'), NULL, 0, 1
  FROM (SELECT DISTINCT workshop_id AS id FROM roles WHERE slug = 'service_advisor') w
 WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.workshop_id = w.id AND r.slug = 'quality_analyst');

INSERT INTO roles (workshop_id, name, name_ar, slug, description, modules, capabilities, is_system, is_active)
SELECT w.id, 'Security Guard', 'حارس الأمن', 'security_guard',
       'Checks the gate pass and releases the vehicle at the gate.',
       JSON_ARRAY('notifications', 'gate-passes'), NULL, 0, 1
  FROM (SELECT DISTINCT workshop_id AS id FROM roles WHERE slug = 'service_advisor') w
 WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.workshop_id = w.id AND r.slug = 'security_guard');

-- The Gate passes page (module 'gate-passes'): the Security Guard (above),
-- and the roles that issue gate passes or run the workshop.
UPDATE roles
   SET modules = JSON_ARRAY_APPEND(modules, '$', 'gate-passes')
 WHERE slug IN ('general_manager', 'workshop_manager', 'service_advisor')
   AND modules IS NOT NULL AND JSON_TYPE(modules) = 'ARRAY'
   AND NOT JSON_CONTAINS(modules, '"gate-passes"');
