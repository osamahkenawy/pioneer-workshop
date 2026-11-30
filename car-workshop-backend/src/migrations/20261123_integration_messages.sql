-- Integrations hub (WS2 demo, 23 Nov 2026): one log of every message exchanged with an
-- outside system — ADNOC ERP, TAMM, Meta WhatsApp / Instagram / Facebook, parts vendors,
-- payments, SMS / e-mail. `sandbox` marks the simulated traffic of a connector running in
-- sandbox mode (no real credentials yet). Written through lib/integration-log.js.
-- Guarded: safe to run twice.
CREATE TABLE IF NOT EXISTS integration_messages (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  workshop_id INT NOT NULL,
  connector   VARCHAR(40) NOT NULL COMMENT 'adnoc_erp, adnoc_fleet, tamm, meta_whatsapp, meta_instagram, meta_facebook, parts_vendor, payments, sms_email, website …',
  direction   ENUM('in','out') NOT NULL,
  event       VARCHAR(80) NOT NULL COMMENT 'e.g. message.received, invoice.posted, ownership.verify',
  reference   VARCHAR(120) NULL COMMENT 'what it is about: WO-…, EST-…, a plate, a phone',
  status      ENUM('success','failed','pending','retrying') NOT NULL DEFAULT 'success',
  attempts    INT NOT NULL DEFAULT 1,
  latency_ms  INT NULL,
  error       VARCHAR(500) NULL,
  payload     JSON NULL,
  response    JSON NULL,
  sandbox     TINYINT(1) NOT NULL DEFAULT 1,
  created_at  TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_im_ws_conn (workshop_id, connector, created_at),
  KEY idx_im_ws_status (workshop_id, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
