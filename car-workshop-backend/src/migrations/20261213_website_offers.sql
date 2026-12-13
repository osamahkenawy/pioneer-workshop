-- ═══════════════════════════════════════════════════════════════════════
-- Website offers (13 Dec 2026): the offers on pioneeruae.com/offers, kept by
-- managers under Customers → Offers and read by the website through
-- GET /api/v1/offers. A website booking may name the offer it came from
-- (appointments.offer_id). Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS website_offers (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workshop_id     INT NOT NULL,
  slug            VARCHAR(80)  NOT NULL COMMENT 'Web address name: /offers/<slug>',
  title_en        VARCHAR(160) NOT NULL,
  title_ar        VARCHAR(160) NULL,
  tag_en          VARCHAR(80)  NULL COMMENT 'Short label above the title, e.g. Summer ready',
  tag_ar          VARCHAR(80)  NULL,
  description_en  TEXT NULL,
  description_ar  TEXT NULL,
  terms_en        VARCHAR(500) NULL,
  terms_ar        VARCHAR(500) NULL,
  image_url       VARCHAR(500) NULL COMMENT '/uploads/offers/… or a full https:// URL',
  price_aed       DECIMAL(10,2) NULL COMMENT 'Offer price incl. VAT; NULL shows no price',
  was_price_aed   DECIMAL(10,2) NULL COMMENT 'Crossed-out regular price',
  cta_type        ENUM('book','link') NOT NULL DEFAULT 'book' COMMENT 'book: opens the booking form; link: goes to cta_url',
  cta_label_en    VARCHAR(60)  NULL,
  cta_label_ar    VARCHAR(60)  NULL,
  cta_url         VARCHAR(500) NULL COMMENT 'For cta_type=link: a path on the website or a full URL',
  service_codes   JSON NULL COMMENT 'For cta_type=book: services to pre-select (website booking service codes)',
  starts_on       DATE NULL COMMENT 'Shown from this day (Dubai); NULL = now',
  ends_on         DATE NULL COMMENT 'Shown until the end of this day (Dubai); NULL = no end',
  is_active       TINYINT(1) NOT NULL DEFAULT 1,
  sort_order      INT NOT NULL DEFAULT 0,
  created_by      INT NULL,
  updated_by      INT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_offer_slug (workshop_id, slug),
  KEY idx_offer_live (workshop_id, is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col := (SELECT COUNT(*) FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'offer_id');
SET @sql := IF(@col = 0,
  "ALTER TABLE appointments ADD COLUMN offer_id INT UNSIGNED NULL COMMENT 'The website offer the booking came from' AFTER external_reference",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- The three offers on pioneeruae.com/offers on 13 Dec 2026, so the site looks the same after the switch.
INSERT IGNORE INTO website_offers
  (workshop_id, slug, title_en, title_ar, tag_en, tag_ar, description_en, description_ar, terms_en, terms_ar,
   image_url, cta_type, cta_label_en, cta_label_ar, cta_url, service_codes, sort_order)
VALUES
  (1, 'health-check', 'Free 360° vehicle health check', 'فحص شامل 360° مجاني للسيارة',
   'With any periodic service', 'مع أي خدمة دورية',
   'Book any periodic maintenance package and get a full multi-point inspection report of your car.',
   'احجز أي باقة صيانة دورية واحصل على تقرير فحص شامل متعدد النقاط لسيارتك.',
   'Valid at all Pioneer branches. Ask your service advisor for details.',
   'ساري في جميع فروع بايونير. اسأل مستشار الخدمة عن التفاصيل.',
   '/uploads/offers/tech-diagnostics.webp', 'book', 'Book this offer', 'احجز هذا العرض', NULL,
   JSON_ARRAY('periodic-services'), 10),
  (1, 'summer-ac', 'A/C check before the heat', 'فحص التكييف قبل الحر',
   'Summer ready', 'جاهز للصيف',
   'Performance and leak test with refrigerant refill, so your A/C keeps up when it matters.',
   'اختبار الأداء والتسريب مع إعادة تعبئة غاز التبريد، ليبقى التكييف قوياً حين تحتاجه.',
   'Price confirmed after inspection on your car.', 'يتم تأكيد السعر بعد فحص سيارتك.',
   '/uploads/offers/tech-engine.webp', 'book', 'Book this offer', 'احجز هذا العرض', NULL,
   JSON_ARRAY('ac-services'), 20),
  (1, 'fleet', 'Fleet maintenance contracts', 'عقود صيانة الأساطيل',
   'For businesses', 'للشركات',
   'One partner for your whole fleet: scheduled servicing, on-account billing and online approvals.',
   'شريك واحد لأسطولك بالكامل: صيانة مجدولة، فوترة على الحساب، وموافقات عبر الإنترنت.',
   'Tailored per fleet size and vehicle mix.', 'مصمم حسب حجم الأسطول وأنواع المركبات.',
   '/uploads/offers/workshop-floor.webp', 'link', 'Learn more', 'اعرف المزيد', '/fleet-management',
   NULL, 30);
