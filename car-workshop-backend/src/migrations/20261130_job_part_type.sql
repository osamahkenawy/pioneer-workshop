-- ═══════════════════════════════════════════════════════════════════════
-- Client feedback (30 Nov 2026): "Add part type for each job on the
-- estimation page." Each job of an estimate has one part type (Genuine,
-- After-Market or Used) chosen by the Service Advisor; the Store prices
-- that type only and the customer approves the job at it.
--
-- estimate_lines.part_type: the job's part type, on each line of the job
-- (NULL = an older estimate: the estimate's parts_preference applies).
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'estimate_lines' AND column_name = 'part_type');
SET @sql := IF(@col = 0,
  "ALTER TABLE estimate_lines ADD COLUMN part_type VARCHAR(20) NULL COMMENT 'The job''s part type: genuine / after_market / used (30 Nov 2026)' AFTER part_option",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
