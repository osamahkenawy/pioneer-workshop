/*
 * The sidebar (owner, 30 Nov 2026: "the sidebar menu should be easy, and
 * filled with the features in groups and subgroups"; "don't make the user
 * scroll a lot"): a few headed groups; an item is one page, or a parent that
 * opens its pages beneath it. There are no tabs across the top any more.
 *
 * Item: `{ path }` one page, or `{ key, children }` a parent. `Icon`; `label`
 * its own name (else its page's, for a parent its first page's); `badgeKey` a
 * live count beside it (Inbox).
 * Child: a page path, or `{ path, query, label, module }`: `query` makes it a
 * view of that page's list (Inspection job cards = /job-cards?stage=inspection),
 * lit only while the address carries that query; `module` a menu key the view
 * needs besides its page's (Enquiries).
 * Who may open each page comes from pages.js; an item with no page the user
 * may open is hidden, and so is a group with no items.
 */
import {
  Activity, Tools, ChatLines, User, Calendar, ClipboardCheck, Garage, QrCode, CheckCircle,
  CreditCard, Car, Wrench, Archive, StatsUpSquare, Settings, Key, Group, TaskList, ScanBarcode, ViewGrid, DashboardSpeed,
  Community, Clock, DataTransferBoth,
  BookStack, Database,
} from 'iconoir-react';
import { hasModule } from '../../lib/modules';
import { pageFor, canOpen, pageLabel, pageEntry } from './pages';

const L = (key, def) => ({ key, def });

export const SHELL_GROUPS = [
  {
    // No heading: the start pages
    key: 'home',
    items: [
      { path: '/dashboard', Icon: Activity },
      // The technician app's start page
      { path: '/mechanic', Icon: Tools },
      // WhatsApp, Instagram, Facebook, website, phone and e-mail in one inbox
      { path: '/inbox', Icon: ChatLines, badgeKey: 'inbox' },
    ],
  },
  {
    // Technicians only (their routes are technician-only)
    key: 'tools', labelDefault: 'Tools',
    items: [
      { path: '/mechanic/scan', Icon: QrCode },
      { path: '/mechanic/history', Icon: CheckCircle },
    ],
  },
  {
    key: 'work', labelDefault: 'Work',
    items: [
      // A job from the work order to the job card (Steps 1 to 7), and comebacks
      { key: 'work-orders', Icon: ClipboardCheck, children: [
        '/work-orders',
        '/job-cards',
        // The technical inspections still being written (Step 4)
        { path: '/technical-reports', query: 'status=draft', label: L('shell.nav.technical_inspection', 'Technical inspection') },
        '/technical-reports',
        // The digital inspection's checklists (WS2 2A.4.1)
        '/inspection-templates',
        '/estimates',
        '/fleet-intake',
        '/warranty-claims',
      ] },
      // The gate (client feedback, 27 Nov 2026): the Security Guard's page
      { path: '/gate-passes', Icon: Key },
    ],
  },
  {
    key: 'boards', labelDefault: 'Status boards',
    items: [
      { path: '/vehicle-board', Icon: Garage },
      { path: '/team-leader', Icon: Group, label: L('shell.nav.team_status_board', 'Team status board') },
      { path: '/job-assignment', Icon: TaskList, label: L('shell.nav.job_assignment_board', 'Job assignment board') },
      { path: '/scan-station', Icon: ScanBarcode },
    ],
  },
  {
    key: 'crm', labelDefault: 'CRM',
    items: [
      { key: 'customers', Icon: User, children: [
        // An Enquiries-only role gets the Enquiries entry alone (the page opens for either key)
        { path: '/customers', module: 'customers' },
        // Customers and enquiries are one page (18 Nov 2026, point 2): its "Open enquiries" filter
        { path: '/customers', query: 'stage=enquiry', label: L('common.enquiries', 'Enquiries'), module: 'enquiries' },
        '/website-bookings',
        '/offers',
        '/crm/reminders', '/crm/tasks', '/complaints', '/customer-feedback', '/customer-experience',
      ] },
    ],
  },
  {
    // Planning and control (owner, 30 Nov 2026: "put bookings somewhere else,
    // like management — and it shouldn't be 'Bookings'"): the appointments
    // and the workshop's capacity (the client's "Appointments & Workshop
    // Planning"), then invoices and reports.
    key: 'management', labelDefault: 'Management',
    items: [
      { path: '/appointments', Icon: Calendar, label: L('shell.nav.appointments', 'Appointments') },
      { path: '/capacity', Icon: DashboardSpeed },
      { path: '/invoices', Icon: CreditCard },
      { path: '/reports', Icon: StatsUpSquare },
    ],
  },
  {
    key: 'masters', labelDefault: 'Masters',
    items: [
      { path: '/vehicles', Icon: Car },
      { key: 'technicians', Icon: Wrench, children: ['/mechanics', '/technician-kpi', '/performance'] },
      { key: 'parts', Icon: Archive, label: L('shell.nav.parts_stores', 'Parts & stores'), children: ['/store', '/inventory', '/parts'] },
      { path: '/catalogue', Icon: BookStack },
      { path: '/orbits', Icon: Database },
      { path: '/service-bays', Icon: ViewGrid },
    ],
  },
  {
    // HR (owner, 30 Nov 2026): no payroll, no recruitment — the org chart of
    // the staff and technicians, the attendance register and transfers.
    key: 'hr', labelDefault: 'HR',
    items: [
      { path: '/hr', Icon: Community },
      { path: '/hr/attendance', Icon: Clock },
      { path: '/hr/transfers', Icon: DataTransferBoth },
    ],
  },
  {
    key: 'system', labelDefault: 'System',
    items: [
      { key: 'settings', Icon: Settings, children: ['/settings', '/notifications', '/integrations-hub', '/api-keys'] },
    ],
  },
];

export const matchesPath = (pathname, base) => pathname === base || pathname.startsWith(`${base}/`);

/** Pages that keep a menu entry lit without one of their own (Customers: the old /enquiries address, Customer 360) */
const extraMatch = { '/customers': ['/enquiries', '/crm/customers'] };

const asChild = (child) => (typeof child === 'string' ? { path: child } : child);

/** A menu entry's name: its own, else its page's */
export const leafLabel = (t, leaf) => (leaf.label ? t(leaf.label.key, leaf.label.def) : pageLabel(t, leaf.path));

/** A sidebar item's name: a parent's own or its first page's; an item showing one page, that page's */
export function itemLabel(t, item) {
  if (!item.parent) return leafLabel(t, item.leaves[0]);
  if (item.label) return t(item.label.key, item.label.def);
  return pageLabel(t, asChild(item.children[0]).path);
}

/**
 * The groups this user sees. Each item gets `leaves` (the menu entries the
 * user may open, in order: `{ key, path, query, label, to, match }`), `to`
 * (where it opens: its first entry) and `parent` (more than one entry: it
 * opens beneath itself).
 */
export function shellNavFor(user, manager) {
  const allowed = (def) => canOpen(pageFor(def.path), user, manager) && (!def.module || hasModule(user, def.module));
  const leafOf = (def) => {
    const href = def.query ? `${def.path}?${def.query}` : null;
    return {
      key: href || def.path,
      path: def.path,
      query: def.query || null,
      label: def.label || null,
      to: href || pageEntry(pageFor(def.path), user),
      match: href ? [] : [def.path, ...(extraMatch[def.path] || [])],
    };
  };
  return SHELL_GROUPS
    .map(group => ({
      ...group,
      items: group.items
        .map(item => {
          const defs = item.children ? item.children.map(asChild) : [{ path: item.path, label: item.label }];
          const leaves = defs.filter(allowed).map(leafOf);
          if (!leaves.length) return null;
          return { ...item, key: item.key || item.path, leaves, to: leaves[0].to, parent: leaves.length > 1 };
        })
        .filter(Boolean),
    }))
    .filter(group => group.items.length > 0);
}

/** Does the address carry every name=value of `query`? */
function queryMatches(query, search) {
  const have = new URLSearchParams(search || '');
  for (const [name, value] of new URLSearchParams(query)) if (have.get(name) !== value) return false;
  return true;
}

/**
 * How well a menu entry stands for the address (-1: not at all). The longest
 * path wins (/mechanic/scan, not /mechanic); on the same page a view whose
 * query the address carries beats the plain page.
 */
function leafScore(leaf, pathname, search) {
  if (leaf.query) return pathname === leaf.path && queryMatches(leaf.query, search) ? leaf.path.length * 2 + 1 : -1;
  return leaf.match.reduce((best, m) => (matchesPath(pathname, m) ? Math.max(best, m.length * 2) : best), -1);
}

/** The lit menu entry for this address and its sidebar item: `{ item, leaf }`, or null. */
export function activeShellLeaf(groups, { pathname, search }) {
  let best = null; let bestScore = -1;
  for (const group of groups) {
    for (const item of group.items) {
      for (const leaf of item.leaves) {
        const score = leafScore(leaf, pathname, search);
        if (score > bestScore) { best = { item, leaf }; bestScore = score; }
      }
    }
  }
  return best;
}
