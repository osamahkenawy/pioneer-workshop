-- ═══════════════════════════════════════════════════════════════════════
-- HR module (owner, 30 Nov 2026): "No payroll, no recruitment. Only
-- attendance and transfer, and an org chart where they can add the
-- technicians and the staff."
--
-- hr_positions   the org chart: a position (title, department) reporting to
--                another position, held by a staff user or a technician, or
--                vacant. A person holds one position.
-- hr_transfers   each move of a person from one position to another, with
--                the date it takes effect and the reason (the history).
-- hr_attendance  one row per person per day: present, late, absent, on
--                leave, day off, half day; check-in / check-out times.
--
-- A technician marked absent or on leave also gets a technician_leave row
-- (source 'hr', external_ref 'att:<date>:<technician id>'), so the workshop
-- capacity planner counts them out that day.
--
-- The 'hr' menu module goes to the Workshop Manager's role.
-- Idempotent: safe to run twice.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS hr_positions (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id  INT NOT NULL,
  title        VARCHAR(120) NOT NULL,
  department   VARCHAR(60) NULL,
  parent_id    INT NULL COMMENT 'The position this one reports to (NULL = top of the chart)',
  person_type  ENUM('user','mechanic') NULL COMMENT 'Who holds it: a staff user or a technician (NULL = vacant)',
  person_id    INT NULL,
  sort_order   INT NOT NULL DEFAULT 0,
  created_by   INT NULL,
  created_at   TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_hr_positions_tree (workshop_id, parent_id),
  UNIQUE KEY uq_hr_positions_person (workshop_id, person_type, person_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_transfers (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id      INT NOT NULL,
  person_type      ENUM('user','mechanic') NOT NULL,
  person_id        INT NOT NULL,
  person_name      VARCHAR(150) NULL,
  from_position_id INT NULL,
  from_title       VARCHAR(120) NULL,
  from_department  VARCHAR(60) NULL,
  from_reports_to  VARCHAR(150) NULL,
  to_position_id   INT NULL,
  to_title         VARCHAR(120) NULL,
  to_department    VARCHAR(60) NULL,
  to_reports_to    VARCHAR(150) NULL,
  effective_date   DATE NOT NULL,
  reason           VARCHAR(500) NULL,
  created_by       INT NULL,
  created_at       TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hr_transfers (workshop_id, effective_date),
  KEY idx_hr_transfers_person (workshop_id, person_type, person_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_attendance (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  workshop_id  INT NOT NULL,
  person_type  ENUM('user','mechanic') NOT NULL,
  person_id    INT NOT NULL,
  att_date     DATE NOT NULL,
  status       ENUM('present','late','absent','leave','off','half_day') NOT NULL,
  check_in     TIME NULL,
  check_out    TIME NULL,
  note         VARCHAR(255) NULL,
  recorded_by  INT NULL,
  created_at   TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_attendance (workshop_id, person_type, person_id, att_date),
  KEY idx_hr_attendance_day (workshop_id, att_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE roles
   SET modules = JSON_ARRAY_APPEND(modules, '$', 'hr')
 WHERE slug = 'workshop_manager' AND modules IS NOT NULL
   AND NOT JSON_CONTAINS(modules, '"hr"');
