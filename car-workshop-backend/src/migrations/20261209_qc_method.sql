-- ═══════════════════════════════════════════════════════════════════════
-- Quality check method (client feedback, 9 Dec 2026): the quality check
-- records how it was done — Test drive or Inspection — beside its result
-- (Pass / Fail, overall_result). Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'qc_checklists' AND column_name = 'qc_method');
SET @sql := IF(@col = 0,
  "ALTER TABLE qc_checklists ADD COLUMN qc_method ENUM('test_drive','inspection') NULL COMMENT 'How the quality check was done' AFTER overall_result",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
