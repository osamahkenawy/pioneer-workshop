-- Sidebar counts (9 Dec 2026): when each person last opened each page, so
-- the menu can show how many new items came in since ("3" beside Website
-- bookings). Idempotent.
CREATE TABLE IF NOT EXISTS nav_seen (
  user_id   INT NOT NULL,
  page_key  VARCHAR(40) NOT NULL,
  seen_at   DATETIME NOT NULL,
  PRIMARY KEY (user_id, page_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
