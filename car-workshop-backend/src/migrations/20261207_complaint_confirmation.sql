-- ═══════════════════════════════════════════════════════════════════════
-- WS2 2B.4.4 (7 Dec 2026): a complaint closes only on a recorded customer
-- confirmation. customer_confirmed_at already exists; this records who
-- recorded it, how the customer confirmed, and the name they gave.
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'disputes' AND column_name = 'customer_confirmed_by');
SET @sql := IF(@col = 0,
  "ALTER TABLE disputes
     ADD COLUMN customer_confirmed_by INT NULL COMMENT 'Staff user who recorded the confirmation' AFTER customer_confirmed_at,
     ADD COLUMN customer_confirmed_via ENUM('in_person','phone','email','whatsapp','portal','letter','signed_link') NULL COMMENT 'How the customer confirmed' AFTER customer_confirmed_by,
     ADD COLUMN customer_confirmed_name VARCHAR(150) NULL COMMENT 'Name the customer gave when confirming' AFTER customer_confirmed_via",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
