-- ═══════════════════════════════════════════════════════════════════════
-- WS2 2B.3.1 (7 Dec 2026): webhook providers retry, sometimes concurrently.
-- The inbox checked for an existing external_message_id before inserting,
-- which two simultaneous retries can both pass. Make the index unique so the
-- database refuses the second copy (NULLs, e.g. internal notes, are allowed).
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
SET @nonunique := (SELECT COUNT(*) FROM information_schema.statistics
                   WHERE table_schema = DATABASE() AND table_name = 'channel_messages'
                     AND index_name = 'idx_cm_ext' AND non_unique = 1);
SET @sql := IF(@nonunique > 0,
  'ALTER TABLE channel_messages DROP INDEX idx_cm_ext, ADD UNIQUE INDEX idx_cm_ext (workshop_id, external_message_id)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
