-- ═══════════════════════════════════════════════════════════════════════
-- Integrations hub (WS2 "Technology & Digital Platform" demo, 23 Nov 2026).
--
-- One row per workshop and connector (ADNOC ERP, ADNOC Fleet, TAMM, Meta
-- WhatsApp / Instagram / Facebook, parts vendors, payments, SMS / e-mail —
-- the catalogue is lib/integration-connectors.js). The website & app
-- connection is built in (API keys + webhooks) and has no row.
--
--   mode     not_connected | sandbox | live. Sandbox = simulated traffic, no
--            external call (the demo); live needs a live adapter
--            (lib/integrations-hub.js LIVE_ADAPTERS) and is refused until one exists.
--   config   the non-secret settings (endpoints, IDs, company code …)
--   secrets  write-only: AES-256-GCM sealed (key from INTEGRATIONS_SECRET_KEY,
--            else JWT_SECRET); the API never returns them, only "set" flags.
--   last_test_*  the last "Test connection" result.
--
-- Messages themselves are in integration_messages (20261123_integration_messages.sql).
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS integration_connectors (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id          INT NOT NULL,
  connector            VARCHAR(40) NOT NULL COMMENT 'lib/integration-connectors.js key: adnoc_erp, adnoc_fleet, tamm, meta_whatsapp …',
  mode                 ENUM('not_connected','sandbox','live') NOT NULL DEFAULT 'not_connected',
  enabled              TINYINT(1) NOT NULL DEFAULT 1 COMMENT '0 = paused: nothing is sent or received',
  config               JSON NULL COMMENT 'non-secret settings',
  secrets              JSON NULL COMMENT 'write-only, sealed (AES-256-GCM); never returned by the API',
  last_test_at         DATETIME NULL,
  last_test_status     ENUM('success','failed') NULL,
  last_test_message    VARCHAR(500) NULL,
  last_test_latency_ms INT NULL,
  updated_by           INT NULL,
  created_at           TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ic_ws_connector (workshop_id, connector)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
