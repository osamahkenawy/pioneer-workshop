-- ═══════════════════════════════════════════════════════════════════════
-- Customer channels inbox (WS2 demo, 23 Nov 2026).
--
-- One inbox for every channel a customer writes in on: WhatsApp, Instagram
-- and Facebook Messenger (Meta), the website, phone calls and e-mail. A
-- conversation is one customer on one channel (WhatsApp: one per number;
-- Instagram / Facebook: one per sender id), matched to a customer record by
-- phone or e-mail, and linked to what it led to — an enquiry, a booking, a
-- work order, a complaint. Every message in and out is also written to
-- integration_messages (lib/integration-log.js), which the Integrations hub
-- reads.
--
-- sandbox = 1 marks simulated traffic: replies are "sent" without a real
-- connector and move sent → delivered → read on their own. demo_seed = 1
-- marks the rows scripts/demo/seed-inbox.mjs made, so it can be re-run.
--
-- Written through routes/inbox.js, routes/channel-webhooks.js and
-- lib/channel-inbox.js. Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS channel_conversations (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id          INT NOT NULL,
  channel              ENUM('whatsapp','instagram','facebook','website','phone','email') NOT NULL,
  contact_name         VARCHAR(200) NULL,
  contact_phone        VARCHAR(50) NULL,
  contact_email        VARCHAR(200) NULL,
  contact_handle       VARCHAR(120) NULL COMMENT 'Instagram @handle / Facebook profile name',
  external_thread_id   VARCHAR(190) NULL COMMENT 'WhatsApp wa_id, Instagram / Messenger sender id, website session',
  customer_id          INT NULL COMMENT 'matched customer (by phone / e-mail, or linked by staff)',
  status               ENUM('open','pending','closed') NOT NULL DEFAULT 'open'
                       COMMENT 'open: needs a reply; pending: waiting on the customer; closed: done',
  assigned_to          INT NULL COMMENT 'users.id',
  subject              VARCHAR(200) NULL,
  last_message_at      DATETIME NULL,
  last_message_preview VARCHAR(255) NULL,
  last_direction       ENUM('in','out','note') NULL,
  unread_count         INT NOT NULL DEFAULT 0,
  enquiry_id           INT NULL,
  appointment_id       INT NULL,
  work_order_id        INT NULL,
  dispute_id           INT NULL COMMENT 'complaint (disputes.id)',
  sandbox              TINYINT(1) NOT NULL DEFAULT 1,
  demo_seed            TINYINT(1) NOT NULL DEFAULT 0,
  closed_at            DATETIME NULL,
  created_at           TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_cc_thread (workshop_id, channel, external_thread_id),
  KEY idx_cc_ws_status (workshop_id, status, last_message_at),
  KEY idx_cc_ws_channel (workshop_id, channel, last_message_at),
  KEY idx_cc_ws_unread (workshop_id, unread_count),
  KEY idx_cc_ws_phone (workshop_id, contact_phone),
  KEY idx_cc_customer (workshop_id, customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS channel_messages (
  id                     BIGINT AUTO_INCREMENT PRIMARY KEY,
  workshop_id            INT NOT NULL,
  conversation_id        INT NOT NULL,
  direction              ENUM('in','out','note') NOT NULL COMMENT 'note: internal, never sent (e.g. a phone call logged)',
  body                   TEXT NOT NULL,
  template_key           VARCHAR(40) NULL COMMENT 'quick template used: booking_confirmation, estimate_link, vehicle_ready, reminder, job_status',
  delivery_status        ENUM('received','queued','sent','delivered','read','failed') NOT NULL DEFAULT 'sent',
  external_message_id    VARCHAR(190) NULL COMMENT 'wamid / mid from the channel',
  error                  VARCHAR(255) NULL,
  sent_by                INT NULL COMMENT 'users.id (out / note)',
  integration_message_id BIGINT NULL COMMENT 'integration_messages.id of the send / receive',
  sandbox                TINYINT(1) NOT NULL DEFAULT 1,
  delivered_at           DATETIME NULL,
  read_at                DATETIME NULL,
  created_at             TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cm_conv (conversation_id, created_at, id),
  KEY idx_cm_ws_status (workshop_id, direction, delivery_status, created_at),
  KEY idx_cm_ext (workshop_id, external_message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- An enquiry created from an Instagram or Facebook conversation is a social
-- media lead: enquiries.contact_method gains 'social', which routes/enquiries.js
-- and lib/crm-cycle.js already wait for (the work order's intake channel
-- becomes 'social'). The existing values are kept as they are.
SET @ty := (SELECT column_type FROM information_schema.columns
            WHERE table_schema = DATABASE() AND table_name = 'enquiries' AND column_name = 'contact_method');
SET @sql := IF(@ty IS NOT NULL AND @ty LIKE 'enum(%' AND @ty NOT LIKE '%''social''%',
  CONCAT('ALTER TABLE enquiries MODIFY COLUMN contact_method ', LEFT(@ty, LENGTH(@ty) - 1), ',''social'') NULL'),
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- The Inbox menu (module key 'inbox') for the roles that answer customers.
UPDATE roles SET modules = JSON_ARRAY_APPEND(COALESCE(modules, JSON_ARRAY()), '$', 'inbox')
 WHERE slug IN ('general_manager','workshop_manager','service_advisor')
   AND JSON_TYPE(COALESCE(modules, JSON_ARRAY())) = 'ARRAY'
   AND NOT JSON_CONTAINS(COALESCE(modules, JSON_ARRAY()), '"inbox"');
