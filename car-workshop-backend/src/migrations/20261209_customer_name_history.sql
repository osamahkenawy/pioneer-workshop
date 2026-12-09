-- ═══════════════════════════════════════════════════════════════════════
-- Customer name history (client request, 9 Dec 2026): a customer on file
-- who comes back from the website under another name (the phone was
-- registered as "Osamah", the booking says "Ahmed") takes the latest name,
-- and each change — from the website or a staff edit — shows on the
-- customer's history (Customer 360) with the old and the new name.
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS customer_name_changes (
  id           INT NOT NULL AUTO_INCREMENT,
  workshop_id  INT NOT NULL,
  customer_id  INT NOT NULL,
  old_name     VARCHAR(255) NULL,
  new_name     VARCHAR(255) NOT NULL,
  source       VARCHAR(40)  NOT NULL COMMENT 'website_booking, website_enquiry, online_booking, enquiry, staff_edit…',
  reference    VARCHAR(100) NULL COMMENT 'The enquiry or booking number that carried the new name',
  changed_by   INT NULL COMMENT 'Staff user, or NULL for the website',
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cnc_customer (workshop_id, customer_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
