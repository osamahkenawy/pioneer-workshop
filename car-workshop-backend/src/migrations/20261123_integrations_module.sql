-- Integrations hub (WS2 demo, 23 Nov 2026): the Workshop Manager sees it (menu module
-- 'integrations', which until now only owners / General Managers had) — as
-- 20261019_workshop_manager_settings.sql did for Settings. Safe to run twice.
UPDATE roles
   SET modules = JSON_ARRAY_APPEND(modules, '$', 'integrations')
 WHERE slug = 'workshop_manager' AND modules IS NOT NULL
   AND NOT JSON_CONTAINS(modules, '"integrations"');
