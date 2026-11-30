-- ═══════════════════════════════════════════════════════════════════════
-- Workshop capacity planner (23 Nov 2026) — lib/capacity.js, routes/capacity.js.
--
-- Gap list (ADNOC WS2, "Appointments & Workshop Planning"): the system had no
-- clear cycle to define workshop capacity from the labour and the bays.
-- Capacity per day = active technicians × shift × efficiency (less leave)
-- and active bays × opening hours, against bookings, booked technician
-- windows and the approved labour still to do on open jobs.
--
-- What is stored:
--   * technician_leave — leave / days off per technician. Entered on the
--     Capacity page now; the HR system (client meeting, 3 Nov 2026, point 13)
--     feeds the same table later (source = 'hr', its own id in external_ref,
--     PUT /api/capacity/leave/hr-sync). lib/technician-availability.js reads
--     it, so a technician on leave today cannot be given a job.
--   * the workshop's capacity settings (opening hours per weekday, shift
--     hours, efficiency, booking buffer, default durations) live in the
--     existing `settings` table, key 'capacity_planner' — no schema change.
--   * the 'capacity' menu module, given to every role that has Bookings, the
--     Team Board, Service Bays or Job Assignment.
--
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS technician_leave (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id   INT NOT NULL,
  mechanic_id   INT NOT NULL,
  start_date    DATE NOT NULL,
  end_date      DATE NOT NULL,
  leave_type    ENUM('annual','sick','training','day_off','public_holiday','other') NOT NULL DEFAULT 'annual',
  hours_off     DECIMAL(4,2) NULL COMMENT 'NULL = the whole day; else the hours off on each day (partial leave)',
  note          VARCHAR(255) NULL,
  source        ENUM('manual','hr') NOT NULL DEFAULT 'manual',
  external_ref  VARCHAR(100) NULL COMMENT 'The HR system''s id for this leave (source = hr)',
  created_by    INT NULL,
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_tl_range (workshop_id, start_date, end_date),
  KEY idx_tl_mechanic (mechanic_id, start_date),
  UNIQUE KEY uq_tl_external (workshop_id, source, external_ref)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The menu module, for the roles that plan the floor or take bookings.
UPDATE roles
   SET modules = JSON_ARRAY_APPEND(modules, '$', 'capacity')
 WHERE modules IS NOT NULL AND JSON_TYPE(modules) = 'ARRAY'
   AND (JSON_CONTAINS(modules, '"appointments"') OR JSON_CONTAINS(modules, '"team-leader"')
        OR JSON_CONTAINS(modules, '"service-bays"') OR JSON_CONTAINS(modules, '"job-assignment"'))
   AND NOT JSON_CONTAINS(modules, '"capacity"');
