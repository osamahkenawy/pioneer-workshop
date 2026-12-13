/*
 * Every staff page the shell can open, with who may open it. The sidebar
 * (navConfig.js) groups these; Protected's route guard reads ROUTE_MODULES.
 *
 * moduleKey: the role module that opens the page (roles.permitted_modules).
 * roles: the legacy fallback for accounts with no role row.
 * Labels: i18nKey, else common.<labelKey>; labelDefault while a string is new.
 * tabs: a page that answers to more than one module (Customers and Enquiries
 * are one page, CustomersTabs.jsx).
 */
import { CUSTOMER_TABS } from '../CustomersTabs';

export const PAGES = [
  { path: '/dashboard',          labelKey: 'dashboard',       moduleKey: 'dashboard',          roles: ['admin', 'dispatcher'] },
  // Technician app. The module keys are the old ones, so roles keep working.
  { path: '/mechanic',           i18nKey: 'technician.my_jobs', labelDefault: 'My Jobs', moduleKey: 'mechanic-dashboard', roles: ['mechanic'] },
  { path: '/mechanic/scan',      i18nKey: 'technician.scan_job_card', labelDefault: 'Scan job card', moduleKey: 'mechanic-scan', roles: ['mechanic'] },
  { path: '/mechanic/history',   i18nKey: 'technician.finished_jobs', labelDefault: 'Finished jobs', moduleKey: 'my-work-orders', roles: ['mechanic'] },

  // Customers, their messages and follow ups
  { path: '/customers',          labelKey: 'customers',       moduleKey: 'customers',          roles: ['admin', 'dispatcher'], tabs: CUSTOMER_TABS },
  // pioneeruae.com bookings (8 Dec 2026): confirmed by the front desk, who hold the Appointments module
  { path: '/website-bookings',   labelKey: 'website_bookings', labelDefault: 'Website bookings', moduleKey: 'appointments', roles: ['admin', 'dispatcher'] },
  // pioneeruae.com/offers (13 Dec 2026): everyone with Customers sees them; managers edit (routes/offers.js)
  { path: '/offers',             labelKey: 'website_offers',  labelDefault: 'Website offers', moduleKey: 'customers', roles: ['admin', 'dispatcher'] },
  // WhatsApp, Instagram, Facebook, website, phone and e-mail in one inbox (23 Nov 2026)
  { path: '/inbox',              labelKey: 'inbox',           labelDefault: 'Inbox', moduleKey: 'inbox', roles: ['admin', 'dispatcher'] },
  { path: '/crm/reminders',      labelKey: 'service_reminders', moduleKey: 'crm-reminders',    roles: ['admin', 'dispatcher'] },
  { path: '/crm/tasks',          labelKey: 'crm_tasks',       moduleKey: 'crm-tasks',          roles: ['admin', 'dispatcher'] },
  { path: '/complaints',         labelKey: 'complaints',      moduleKey: 'complaints',         roles: ['admin', 'dispatcher'] },
  { path: '/customer-feedback',  labelKey: 'customer_feedback', moduleKey: 'customer-feedback', roles: ['admin', 'dispatcher'] },
  { path: '/customer-experience', labelKey: 'customer_experience', moduleKey: 'customer-experience', roles: ['admin', 'dispatcher'] },

  // Bookings and the workshop's hours
  { path: '/appointments',       labelKey: 'bookings',        labelDefault: 'Bookings', moduleKey: 'appointments', roles: ['admin', 'dispatcher'] },
  { path: '/capacity',           labelKey: 'capacity',        labelDefault: 'Workshop capacity', moduleKey: 'capacity', roles: ['admin', 'dispatcher'] },
  // HR (owner, 30 Nov 2026): org chart, attendance, transfers — no payroll, no recruitment
  { path: '/hr',                 i18nKey: 'shell.nav.org_chart',  labelDefault: 'Org chart',  moduleKey: 'hr', roles: ['admin'] },
  { path: '/hr/attendance',      i18nKey: 'shell.nav.attendance', labelDefault: 'Attendance', moduleKey: 'hr', roles: ['admin'] },
  { path: '/hr/transfers',       i18nKey: 'shell.nav.transfers',  labelDefault: 'Transfers',  moduleKey: 'hr', roles: ['admin'] },

  // A job from the work order to the job card, and comebacks
  { path: '/work-orders',        labelKey: 'orders',          moduleKey: 'work-orders',        roles: ['admin', 'dispatcher'] },
  { path: '/job-cards',          labelKey: 'job_cards',       labelDefault: 'Job Cards', moduleKey: 'job-cards', roles: ['admin', 'dispatcher'] },
  { path: '/estimates',          labelKey: 'estimates',       moduleKey: 'estimates',          roles: ['admin', 'dispatcher'] },
  { path: '/fleet-intake',       labelKey: 'fleet_intake',    moduleKey: 'fleet-intake',       roles: ['admin', 'dispatcher'] },
  { path: '/warranty-claims',    labelKey: 'warranty_claims', moduleKey: 'warranty-claims',    roles: ['admin', 'dispatcher'] },
  // The technical reports kept on their own (client feedback, 27 Nov 2026, point 8)
  { path: '/technical-reports',  labelKey: 'technical_reports', labelDefault: 'Technical reports', moduleKey: 'work-orders', roles: ['admin', 'dispatcher'] },
  // The digital inspection's checklists (WS2 2A.4.1): everyone reads, managers edit
  { path: '/inspection-templates', i18nKey: 'shell.nav.inspection_templates', labelDefault: 'Inspection templates', moduleKey: 'work-orders', roles: ['admin', 'dispatcher'] },

  // The workshop floor
  { path: '/vehicle-board',      labelKey: 'vehicle_status_board', labelDefault: 'Vehicle Status Board', moduleKey: 'service-status', roles: ['admin', 'dispatcher'] },
  { path: '/service-bays',       labelKey: 'service_bays',    moduleKey: 'service-bays',       roles: ['admin', 'dispatcher'] },
  { path: '/team-leader',        labelKey: 'team_board',      moduleKey: 'team-leader',        roles: ['admin', 'dispatcher'] },
  // Not 'dispatcher': assigning work is the Team Leader's (job.assign)
  { path: '/job-assignment',     labelKey: 'job_assignment',  moduleKey: 'job-assignment',     roles: ['admin'] },
  // The floor PC with the USB scanner. Rides on the Team Board's module.
  { path: '/scan-station',       labelKey: 'scan_station',    labelDefault: 'Scan station', moduleKey: 'team-leader', roles: ['admin', 'dispatcher'] },
  // The gate: the Security Guard releases the vehicle on its gate pass (point 20)
  { path: '/gate-passes',        labelKey: 'gate_passes',     labelDefault: 'Gate passes', moduleKey: 'gate-passes', roles: ['admin', 'dispatcher'] },

  // Money, vehicles and people
  { path: '/invoices',           labelKey: 'invoices',        moduleKey: 'invoices',           roles: ['admin', 'dispatcher'] },
  { path: '/vehicles',           labelKey: 'vehicles',        moduleKey: 'vehicles',           roles: ['admin', 'dispatcher'] },
  { path: '/mechanics',          labelKey: 'technicians',     labelDefault: 'Technicians', moduleKey: 'mechanics', roles: ['admin', 'dispatcher'] },
  { path: '/technician-kpi',     labelKey: 'technician_kpi',  moduleKey: 'technician-kpi',     roles: ['admin', 'dispatcher'] },
  { path: '/performance',        labelKey: 'performance',     moduleKey: 'performance',        roles: ['admin', 'dispatcher'] },

  // Parts and stores. Inventory and Parts: not 'dispatcher'.
  { path: '/store',              labelKey: 'store',           labelDefault: 'Store', moduleKey: 'store', roles: ['admin', 'dispatcher'] },
  { path: '/inventory',          labelKey: 'inventory',       moduleKey: 'inventory',          roles: ['admin'] },
  // The client's labour codes and item master (13 Dec 2026): read by everyone who builds estimates; managers edit
  // Orbits, the old Oracle system, read live and never copied (13 Dec 2026)
  { path: '/orbits',             labelKey: 'orbits',          labelDefault: 'Orbits (old system)', moduleKey: 'vehicles', roles: ['admin', 'dispatcher'] },
  { path: '/catalogue',          labelKey: 'labour_parts',    labelDefault: 'Labour & parts', moduleKey: 'estimates', roles: ['admin', 'dispatcher'] },
  { path: '/parts',              labelKey: 'parts',           moduleKey: 'parts',              roles: ['admin'] },

  { path: '/reports',            labelKey: 'reports',         moduleKey: 'reports',            roles: ['admin', 'dispatcher'] },

  // System. Templates, logs and broadcasts: managers only (every role carries
  // the 'notifications' module, for the bell).
  { path: '/settings',           labelKey: 'settings',        moduleKey: 'settings',           roles: ['admin'] },
  { path: '/notifications',      labelKey: 'notifications',   moduleKey: 'notifications',      roles: ['admin'], managersOnly: true },
  // ERP and fleet, TAMM, Meta, parts vendors, payments, SMS and e-mail (23 Nov 2026)
  { path: '/integrations-hub',   i18nKey: 'ihub.menu', labelDefault: 'Integrations hub', moduleKey: 'integrations', roles: ['admin'] },
  { path: '/api-keys',           labelKey: 'integrations',    moduleKey: 'integrations',       roles: ['admin'] },
];

const byPath = new Map(PAGES.map(p => [p.path, p]));
export const pageFor = (path) => byPath.get(path);

/** [path, moduleKey] pairs a page answers to: its tabs' (Customers), or its own. */
export const pageModules = (page) => (page.tabs || [page]).map(tab => [tab.path, tab.moduleKey]);

/** May this user open the page? Role modules when the role has a list, else the legacy roles. */
export function canOpen(page, user, manager) {
  if (!page) return false;
  if (page.managersOnly && !manager) return false;
  const permitted = user?.permitted_modules;
  if (Array.isArray(permitted)) return pageModules(page).some(([, key]) => permitted.includes(key));
  return page.roles.includes(user?.role || 'admin');
}

/**
 * Where a page opens for this user: a tabbed page opens the first tab the role
 * has (an Enquiries-only role lands on /enquiries, which shows the Customers page).
 */
export function pageEntry(page, user) {
  if (!page?.tabs) return page?.path;
  const permitted = user?.permitted_modules;
  const tab = page.tabs.find(x => !Array.isArray(permitted) || permitted.includes(x.moduleKey));
  return tab ? tab.path : page.path;
}

/** The page's own name. */
export const pageLabel = (t, path) => {
  const page = byPath.get(path);
  if (!page) return path;
  return t(page.i18nKey || `common.${page.labelKey}`, page.labelDefault);
};

/**
 * Page path → the module that opens it, for Protected's route guard. The
 * Dashboard and the technician app have their own rules; /crm/customers is
 * reached through links only.
 */
export const ROUTE_MODULES = Object.freeze(Object.fromEntries([
  ...PAGES
    .filter(page => page.path !== '/dashboard' && !page.roles.includes('mechanic'))
    .flatMap(pageModules),
  ['/crm/customers', 'crm-customers'],
]));
