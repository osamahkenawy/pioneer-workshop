-- ═══════════════════════════════════════════════════════════════════════
-- Part types per part (client feedback, 9 Dec 2026): on the estimate each
-- part line has its own tick boxes — Genuine / After-Market / Used, any
-- combination — and the Parts Advisor prices a unit price in each ticked
-- type. estimate_lines.part_type now holds the ticked types as a list
-- ('genuine,after_market,used' is 25 characters; it was VARCHAR(20) for one).
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE estimate_lines MODIFY COLUMN part_type VARCHAR(40) NULL;
