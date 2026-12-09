/*
 * Staff and technician app shell, in the Traseallo admin look (delivery
 * service, Figma "Traseallo Admin Dashboard — Redesign", RMbNWDCmzpG8aAZkVjf0zA):
 * a navy sidebar of headed groups whose items open their pages beneath them
 * (owner, 30 Nov 2026: groups and subgroups, no tabs across the top), the
 * signed-in person at the foot of the rail, and a quiet top bar with page
 * search (Ctrl or Cmd + K), language and alerts. One coral for the main
 * action on a page (admin-tokens.css).
 *
 * Widths: full sidebar ≥1180px, icon rail 768–1179px, drawer on phones. The
 * sidebar is one viewport tall; its list scrolls on its own.
 */
import { Fragment, useState, useContext, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Search, NavArrowDown, LogOut, Menu, Xmark, SidebarCollapse, SidebarExpand, Settings, Language, ArrowRight,
} from 'iconoir-react';
import { AuthContext } from '../context/AuthContext';
import { isManager } from '../lib/modules';
import api from '../lib/api';
import NotificationBell from './NotificationBell';
import TrialBanner from './dashboard/TrialBanner';
import { shellNavFor, activeShellLeaf, itemLabel, leafLabel } from './shell/navConfig';
import './Layout.css';

export { ROUTE_MODULES } from './shell/pages';

const RAIL_KEY = 'shell_rail';
const RTL_LANGS = ['ar', 'ur'];
const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'ar', label: 'العربية' },
  { code: 'ur', label: 'اردو' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'tl', label: 'Tagalog' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Español' },
  { code: 'pt', label: 'Português' },
  { code: 'tr', label: 'Türkçe' },
  { code: 'sw', label: 'Kiswahili' },
  { code: 'zh', label: '中文' },
  { code: 'ja', label: '日本語' },
];

// Built-in roles get a translated name; a custom role shows the name it was given
const ROLE_LABELS = {
  superadmin: ['roles.super_admin', 'Super admin'],
  super_admin: ['roles.super_admin', 'Super admin'],
  admin: ['shell.roles.admin', 'Administrator'],
  mechanic: ['shell.roles.technician', 'Technician'],
};

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
const shortcutLabel = () => (isMac ? '⌘K' : 'Ctrl K');

const readStore = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const writeStore = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* blocked */ } };

/** 'desktop' ≥1180 · 'tablet' (icon rail) 768–1179 · 'phone' <768 */
function useViewport() {
  const read = () => (window.innerWidth < 768 ? 'phone' : window.innerWidth < 1180 ? 'tablet' : 'desktop');
  const [viewport, setViewport] = useState(read);
  useEffect(() => {
    const onResize = () => setViewport(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return viewport;
}

/** Closes a popover on an outside click or Escape */
function useDismiss(open, ref, close) {
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, ref, close]);
}

const initials = (name = '') => name.trim().split(/\s+/).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase() || 'U';

function applyDocumentLanguage(lng) {
  const code = String(lng || 'en').slice(0, 2);
  document.documentElement.dir = RTL_LANGS.includes(code) ? 'rtl' : 'ltr';
  document.documentElement.lang = code;
}

/** A sidebar item that is one page */
function NavItem({ item, label, active, rail, count, onNavigate }) {
  const { t } = useTranslation();
  const Icon = item.Icon;
  const shown = count > 99 ? '99+' : count;
  return (
    <Link
      to={item.to}
      className={`sh-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      title={rail ? label : undefined}
      onClick={onNavigate}
    >
      <Icon className="sh-item-icon" width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
      <span className="sh-item-label">{label}</span>
      {count > 0 && (
        <b className="sh-item-badge" aria-label={t('common.unread_n', { count, defaultValue: '{{count}} unread' })}>{shown}</b>
      )}
    </Link>
  );
}

/**
 * A sidebar item with pages beneath it: a button that opens and closes them
 * (it does not navigate); the pages are links, the current one lit. On the
 * icon rail it is a link to its first page.
 */
function NavParent({ item, label, open, activeKey, rail, onToggle, onNavigate, counts = {} }) {
  const { t } = useTranslation();
  const Icon = item.Icon;
  const total = item.leaves.reduce((n, leaf) => n + (counts[leaf.key] || 0), 0);
  const chip = (n) => (n > 0 ? <b className="sh-item-badge" aria-label={t('shell.new_n', { count: n, defaultValue: '{{count}} new' })}>{n > 99 ? '99+' : n}</b> : null);
  const lit = item.leaves.some(leaf => leaf.key === activeKey);
  if (rail) {
    return (
      <Link to={item.to} className={`sh-item${lit ? ' is-active' : ''}`} title={label} aria-label={label} onClick={onNavigate}>
        <Icon className="sh-item-icon" width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
        <span className="sh-item-label">{label}</span>
        {chip(total)}
      </Link>
    );
  }
  const listId = `sh-sub-${item.key}`;
  return (
    <div className={`sh-parent${open ? ' is-open' : ''}`}>
      <button type="button" className={`sh-item sh-item--parent${lit ? (open ? ' is-lit' : ' is-active') : ''}`}
        aria-expanded={open} aria-controls={open ? listId : undefined} onClick={onToggle}>
        <Icon className="sh-item-icon" width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
        <span className="sh-item-label">{label}</span>
        {!open && chip(total)}
        <NavArrowDown className="sh-item-chevron" width={16} height={16} strokeWidth={1.7} aria-hidden="true" />
      </button>
      {open && (
        <div id={listId} className="sh-sub">
          {item.leaves.map(leaf => {
            const on = leaf.key === activeKey;
            return (
              <Link key={leaf.key} to={leaf.to} className={`sh-subitem${on ? ' is-active' : ''}`}
                aria-current={on ? 'page' : undefined} onClick={onNavigate}>
                <span className="sh-item-label">{leafLabel(t, leaf)}</span>
                {chip(counts[leaf.key] || 0)}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LanguageMenu() {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, ref, close);
  const current = String(i18n.resolvedLanguage || i18n.language || 'en').slice(0, 2);
  const label = t('layout.language', 'Language');
  return (
    <div className="sh-pop-anchor" ref={ref}>
      <button type="button" className="sh-lang" onClick={() => setOpen(o => !o)}
        aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}>
        <Language width={17} height={17} strokeWidth={1.7} aria-hidden="true" />
        {current.toUpperCase()}
      </button>
      {open && (
        <div className="sh-menu sh-menu--end sh-menu--lang" role="menu">
          {LANGUAGES.map(lang => (
            <button key={lang.code} type="button" role="menuitemradio" aria-checked={lang.code === current}
              className={`sh-menu-item${lang.code === current ? ' is-current' : ''}`}
              onClick={() => { i18n.changeLanguage(lang.code); applyDocumentLanguage(lang.code); close(); }}>
              <span className="sh-menu-code">{lang.code.toUpperCase()}</span>
              <span lang={lang.code}>{lang.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Search and jump to: every page this person can open (Ctrl or Cmd + K) */
function JumpPalette({ open, onClose, entries }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [hot, setHot] = useState(0);
  const inputRef = useRef(null);
  useEffect(() => { if (open) { setQ(''); setHot(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);
  // Jobs too (9 Dec 2026): a plate (spaces ignored), work order / job card
  // number, VIN, customer name or phone finds the job, for every role.
  const [jobs, setJobs] = useState([]);
  useEffect(() => {
    const needle = q.trim();
    if (!open || needle.replace(/[\s\-/]/g, '').length < 2) { setJobs([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      api.get(`/nav/find?q=${encodeURIComponent(needle)}`)
        .then(r => { if (live && r?.success) setJobs(r.data || []); })
        .catch(() => {});
    }, 220);
    return () => { live = false; clearTimeout(timer); };
  }, [q, open]);
  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const pages = needle ? entries.filter(e => `${e.label} ${e.section}`.toLowerCase().includes(needle)) : entries;
    const jobSection = t('shell.jump_jobs', 'Jobs');
    const found = jobs.map(j => ({
      path: `/work-orders/${j.id}`,
      label: [j.work_order_number, j.plate_number, [j.make, j.model].filter(Boolean).join(' '), j.customer_name].filter(Boolean).join(' · '),
      section: jobSection,
      job: j,
    }));
    return [...found, ...pages];
  }, [q, entries, jobs, t]);
  useEffect(() => { setHot(0); }, [q]);
  if (!open) return null;
  const go = (entry) => { if (entry) { navigate(entry.path); onClose(); } };
  const onKey = (e) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHot(h => Math.min(h + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHot(h => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(results[hot]); }
  };
  let lastSection = null;
  return (
    <div className="sh-palette-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sh-palette" role="dialog" aria-modal="true" aria-label={t('shell.jump', 'Go to a page')}>
        <div className="sh-palette-input">
          <Search width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
          <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey}
            placeholder={t('shell.jump_placeholder_jobs', 'Plate, work order, VIN, customer — or a page')}
            aria-label={t('shell.jump', 'Go to a page')} />
          <kbd className="sh-kbd">Esc</kbd>
        </div>
        <div className="sh-palette-list" role="listbox">
          {results.length === 0 && <div className="sh-palette-empty">{t('shell.jump_none_jobs', 'No job or page matches that.')}</div>}
          {results.map((entry, i) => {
            const head = entry.section !== lastSection ? entry.section : null;
            lastSection = entry.section;
            return (
              <div key={entry.path}>
                {head && <div className="sh-palette-section">{head}</div>}
                <button type="button" role="option" aria-selected={i === hot}
                  className={`sh-menu-item${i === hot ? ' is-hot' : ''}`}
                  onMouseEnter={() => setHot(i)} onClick={() => go(entry)}>
                  <span style={{ flex: 1 }} dir={entry.job ? 'auto' : undefined}>{entry.label}</span>
                  {entry.job && <span className="sh-palette-tag">{String(entry.job.status || '').replace(/_/g, ' ')}</span>}
                  <ArrowRight width={14} height={14} strokeWidth={1.7} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function Layout({ children }) {
  const { user, logout } = useContext(AuthContext);
  const location = useLocation();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const viewport = useViewport();
  const isPhone = viewport === 'phone';
  const [railPref, setRailPref] = useState(() => readStore(RAIL_KEY) === '1');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const userRef = useRef(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useDismiss(menuOpen, userRef, closeMenu);

  const rail = !isPhone && (viewport === 'tablet' || railPref);
  const manager = isManager(user);
  const groups = useMemo(() => shellNavFor(user, manager), [user, manager]);
  const active = activeShellLeaf(groups, location);
  const activeKey = active?.leaf.key;
  const activeParentKey = active?.item.parent ? active.item.key : null;
  const homePath = groups[0]?.items[0]?.to || '/dashboard';

  // The current page's item is open (again after every move); a click on any
  // item opens or closes it, without closing the current page's item — opening
  // another group no longer hides where you are (owner, 30 Nov 2026).
  const [openKeys, setOpenKeys] = useState(() => new Set(activeParentKey ? [activeParentKey] : []));
  useEffect(() => { setOpenKeys(new Set(activeParentKey ? [activeParentKey] : [])); }, [activeParentKey, location.pathname, location.search]);
  const toggleOpen = (key) => setOpenKeys(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const openKey = [...openKeys].at(-1) || null;

  // Keep the open item and the current page in sight in the menu's own scroll
  const navRef = useRef(null);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const reveal = (el) => {
      if (!el) return;
      const box = nav.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.bottom > box.bottom) nav.scrollTop += Math.min(r.bottom - box.bottom + 8, Math.max(0, r.top - box.top - 8));
      else if (r.top < box.top) nav.scrollTop -= box.top - r.top + 8;
    };
    reveal(nav.querySelector('.sh-parent.is-open'));
    reveal(nav.querySelector('.is-active'));
  }, [openKey, activeKey, rail]);

  // Live counts beside menu items (Inbox unread), polled while the item is on this person's menu
  const [badges, setBadges] = useState({});
  const hasInbox = groups.some(g => g.items.some(i => i.badgeKey === 'inbox'));
  useEffect(() => {
    if (!hasInbox) return undefined;
    let live = true;
    const load = () => api.get('/inbox/counts')
      .then(r => { if (live && r?.success) setBadges(b => ({ ...b, inbox: Number(r.data?.unread_conversations || 0) })); })
      .catch(() => {});
    load();
    const timer = setInterval(load, 30000);
    return () => { live = false; clearInterval(timer); };
  }, [hasInbox, location.pathname]);

  // New since you last opened it, beside each page (9 Dec 2026): GET /nav/counts;
  // opening a page clears its number (POST /nav/seen).
  const [navCounts, setNavCounts] = useState({});
  useEffect(() => {
    let live = true;
    const load = () => api.get('/nav/counts')
      .then(r => { if (live && r?.success) setNavCounts(r.data || {}); })
      .catch(() => {});
    const seen = activeKey && activeKey in navCounts ? activeKey : null;
    if (seen) {
      setNavCounts(c => ({ ...c, [seen]: 0 }));
      api.post('/nav/seen', { page: seen }).catch(() => {}).finally(load);
    } else load();
    const timer = setInterval(load, 30000);
    return () => { live = false; clearInterval(timer); };
    // navCounts is read only to know the page keys; reloading on it would loop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, Object.keys(navCounts).length]);

  // Mirror the shell before the first paint (Arabic, Urdu)
  useLayoutEffect(() => { applyDocumentLanguage(i18n.resolvedLanguage || i18n.language); }, [i18n.language, i18n.resolvedLanguage]);
  useEffect(() => { setDrawerOpen(false); setMenuOpen(false); setPaletteOpen(false); }, [location.pathname]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(o => !o); }
      if (e.key === 'Escape' && isPhone) setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isPhone]);

  const toggleRail = () => setRailPref((r) => { writeStore(RAIL_KEY, r ? null : '1'); return !r; });

  const groupLabel = (group) => t(`shell.groups.${group.key}`, group.labelDefault);
  // Every menu entry, views included, under its item's (or group's) name
  const paletteEntries = useMemo(() => {
    const seen = new Set();
    return groups.flatMap(group => group.items.flatMap(item => item.leaves.map(leaf => ({
      path: leaf.query ? leaf.to : leaf.path,
      label: leafLabel(t, leaf),
      section: item.parent ? itemLabel(t, item) : (group.labelDefault ? groupLabel(group) : ''),
    })))).filter(entry => !seen.has(entry.path) && seen.add(entry.path));
  }, [groups, t, i18n.language]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const userName = user?.full_name || user?.username || '';
  const roleLabel = ROLE_LABELS[user?.role]
    ? t(...ROLE_LABELS[user.role])
    : (user?.role_name || (user?.role === 'dispatcher' ? t('roles.staff', 'Staff') : String(user?.role || '').replace(/_/g, ' ')));
  const canOpenSettings = groups.some(g => g.items.some(i => i.leaves.some(leaf => leaf.path === '/settings')));

  // The page is mounted afresh when another menu page opens, also when two
  // share a component (Work orders and Job cards are one list in two modes);
  // a view of the same page (?stage=inspection) is the page's own business.
  const pageKey = active?.leaf.path || `/${location.pathname.split('/')[1] || ''}`;

  const shellClass = [
    'sh-shell',
    rail ? 'is-rail' : '',
    isPhone ? 'is-phone' : '',
    isPhone && drawerOpen ? 'is-drawer-open' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={shellClass}>
      <a className="sh-skip" href="#sh-main">{t('shell.skip', 'Skip to content')}</a>
      {isPhone && drawerOpen && <div className="sh-scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}

      <aside className="sh-sidebar" aria-label={t('shell.menu', 'Main menu')}>
        <div className="sh-brand">
          <Link to={homePath} className="sh-brand-link" title="Pioneer Car Service Center">
            <img className="sh-logo" src="/assets/images/logos/pioneer/pioneer_logo_white.svg" alt="Pioneer Car Service Center" />
            <span className="sh-logo-mark" aria-hidden="true">P</span>
          </Link>
          {isPhone ? (
            <button type="button" className="sh-railbtn" onClick={() => setDrawerOpen(false)}
              aria-label={t('shell.close_menu', 'Close menu')} title={t('shell.close_menu', 'Close menu')}>
              <Xmark width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
            </button>
          ) : viewport === 'desktop' && (
            <button type="button" className="sh-railbtn" onClick={toggleRail}
              aria-label={rail ? t('shell.expand', 'Expand menu') : t('shell.collapse', 'Collapse menu')}
              title={rail ? t('shell.expand', 'Expand menu') : t('shell.collapse', 'Collapse menu')}
              aria-expanded={!rail}>
              {rail
                ? <SidebarExpand width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
                : <SidebarCollapse width={18} height={18} strokeWidth={1.7} aria-hidden="true" />}
            </button>
          )}
        </div>

        <nav className="sh-nav" ref={navRef}>
          {groups.map(group => (
            <div key={group.key} className="sh-group" {...(group.labelDefault ? { role: 'group', 'aria-label': groupLabel(group) } : {})}>
              {group.labelDefault && <div className="sh-group-label" aria-hidden="true">{groupLabel(group)}</div>}
              {group.items.map(item => (item.parent ? (
                <NavParent
                  key={item.key}
                  item={item}
                  label={itemLabel(t, item)}
                  open={openKeys.has(item.key)}
                  activeKey={activeKey}
                  rail={rail}
                  counts={navCounts}
                  onToggle={() => toggleOpen(item.key)}
                  onNavigate={() => isPhone && setDrawerOpen(false)}
                />
              ) : (
                <NavItem
                  key={item.key}
                  item={item}
                  label={itemLabel(t, item)}
                  active={activeKey === item.leaves[0].key}
                  rail={rail}
                  count={item.badgeKey ? badges[item.badgeKey] : (navCounts[item.leaves[0].key] || 0)}
                  onNavigate={() => isPhone && setDrawerOpen(false)}
                />
              )))}
            </div>
          ))}
        </nav>

        <div className="sh-user" ref={userRef}>
          <button type="button" className="sh-user-btn" onClick={() => setMenuOpen(o => !o)}
            aria-haspopup="menu" aria-expanded={menuOpen}
            aria-label={t('shell.account', 'Account menu')} title={rail ? userName : undefined}>
            <span className="sh-avatar" aria-hidden="true">{initials(userName)}</span>
            <span className="sh-user-text">
              <span className="sh-user-name">{userName}</span>
              {roleLabel && <span className="sh-user-role">{roleLabel}</span>}
            </span>
            <NavArrowDown className="sh-user-chevron" width={16} height={16} strokeWidth={1.7} aria-hidden="true" />
          </button>
          {menuOpen && (
            <div className="sh-menu sh-menu--user" role="menu">
              <div className="sh-menu-head">
                <span className="sh-avatar" aria-hidden="true">{initials(userName)}</span>
                <span className="sh-menu-head-text">
                  <strong>{userName}</strong>
                  {user?.email && <span>{user.email}</span>}
                  {roleLabel && <span className="sh-menu-role">{roleLabel}</span>}
                </span>
              </div>
              {canOpenSettings && (
                <Link to="/settings" className="sh-menu-item" role="menuitem" onClick={closeMenu}>
                  <Settings width={16} height={16} strokeWidth={1.7} aria-hidden="true" />
                  {t('common.settings')}
                </Link>
              )}
              <button type="button" className="sh-menu-item sh-menu-item--danger" role="menuitem" onClick={handleLogout}>
                <LogOut width={16} height={16} strokeWidth={1.7} aria-hidden="true" />
                {t('common.logout')}
              </button>
            </div>
          )}
        </div>
      </aside>

      <header className="sh-topbar">
        {isPhone && (
          <button type="button" className="sh-iconbtn" onClick={() => setDrawerOpen(true)}
            aria-label={t('shell.open_menu', 'Open menu')} title={t('shell.open_menu', 'Open menu')} aria-expanded={drawerOpen}>
            <Menu width={18} height={18} strokeWidth={1.7} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="sh-search" onClick={() => setPaletteOpen(true)}
          aria-label={t('shell.jump_open', 'Go to a page ({{shortcut}})', { shortcut: shortcutLabel() })}
          aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
          <Search className="sh-search-icon" width={17} height={17} strokeWidth={1.7} aria-hidden="true" />
          <span className="sh-search-text">{t('shell.search_jobs', 'Search: plate, work order, customer, or a page…')}</span>
          <kbd className="sh-kbd" aria-hidden="true">{shortcutLabel()}</kbd>
        </button>
        <div className="sh-topbar-gap" />
        <LanguageMenu />
        <span className="sh-bell"><NotificationBell /></span>
      </header>

      <main id="sh-main" className="main-content sh-main" tabIndex={-1}>
        <TrialBanner />
        <Fragment key={pageKey}>{children}</Fragment>
      </main>

      <JumpPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} entries={paletteEntries} />
    </div>
  );
}
