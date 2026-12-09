-- The customer's latest e-mail (9 Dec 2026): customer_name_changes also keeps
-- e-mail changes; `field` says which. Idempotent.
SET @c := (SELECT COUNT(*) FROM information_schema.columns
            WHERE table_schema = DATABASE() AND table_name = 'customer_name_changes' AND column_name = 'field');
SET @s := IF(@c = 0, "ALTER TABLE customer_name_changes ADD COLUMN field ENUM('name','email') NOT NULL DEFAULT 'name' AFTER customer_id", 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
