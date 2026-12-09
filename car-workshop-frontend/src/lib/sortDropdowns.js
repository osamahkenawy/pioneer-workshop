/**
 * Every dropdown in alphabetical order (client request, 9 Dec 2026: "sort any
 * dropdown on the website or system in alphabetical order").
 *
 * The app has 150+ <select>s fed by static lists, translations and the API,
 * so rather than sorting each list at its source this watches the page and
 * puts the options of every <select> and <datalist> in order, in the page's
 * language (numbers inside names in number order: "Bay 2" before "Bay 10").
 * It runs again whenever a list's options or their text change (new data,
 * switching language). The chosen value is kept.
 *
 * Kept in place:
 *   - at the top: the prompt or "all" entry (value "", "all" or "any", or a
 *     disabled entry), as the list had them;
 *   - at the bottom: "Other" (e.g. "Other — type the make");
 *   - a list whose entries are all numbers, times, dates or periods
 *     (hours, years, page sizes, "Today / This week / This month", months,
 *     weekdays, "Low (under 60%) / Mid / High"), whose order is the meaning;
 *   - a <select> or <datalist> marked data-keep-order, or inside an element
 *     marked so: the opt-out for a list whose order matters.
 * Within an <optgroup> the options are sorted; the groups stay where they are.
 */

const MONTHS_DAYS = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tue(s(day)?)?|wed(nesday)?|thu(r(s(day)?)?)?|fri(day)?|sat(urday)?|sun(day)?|يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر|الاثنين|الإثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|السبت|الأحد|الاحد)$/i;
const PERIOD = /(today|yesterday|tomorrow|\bday|daily|week|month|quarter|year|hour|minute|اليوم|أمس|غد|يوم|أسبوع|اسبوع|شهر|ربع|سنة|سنوي|ساعة|دقيقة)/i;
const OTHER = /^(other\b|others\b|أخرى|اخرى|غير ذلك)/i;

const text = o => (o.label || o.textContent || o.value || '').trim();

function pinnedTop(o) {
  const v = String(o.value ?? '').trim().toLowerCase();
  return v === '' || v === 'all' || v === 'any' || o.disabled || o.hasAttribute('data-pin-top');
}

function pinnedBottom(o) {
  const v = String(o.value ?? '').trim().toLowerCase().replace(/^_+|_+$/g, '');
  return v === 'other' || OTHER.test(text(o)) || o.hasAttribute('data-pin-bottom');
}

/** A list whose order is its meaning: numbers, dates, times, periods, months, weekdays. */
function sequential(options) {
  const texts = options.map(text).filter(Boolean);
  if (texts.length < 2) return true;
  return texts.every(s => /\d/.test(s))
    || texts.every(s => MONTHS_DAYS.test(s.replace(/[.,]/g, '')))
    || texts.every(s => PERIOD.test(s));
}

let collator;
let collatorLang;
function compare(a, b) {
  const lang = document.documentElement.lang || undefined;
  if (!collator || collatorLang !== lang) {
    try { collator = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' }); }
    catch { collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); }
    collatorLang = lang;
  }
  return collator.compare(text(a), text(b));
}

/** Sorts the options directly inside `parent` (a select, datalist or optgroup). */
function sortChildren(parent) {
  const options = Array.from(parent.children).filter(c => c.tagName === 'OPTION');
  if (options.length < 3) return false;
  const top = [];
  const bottom = [];
  const rest = [];
  options.forEach((o, i) => {
    // Only the prompt entries the list starts with stay on top; a disabled
    // entry further down is sorted with the rest.
    if (top.length === i && pinnedTop(o)) top.push(o);
    else if (pinnedBottom(o)) bottom.push(o);
    else rest.push(o);
  });
  if (sequential(rest)) return false;
  const sorted = [...top, ...[...rest].sort(compare), ...bottom];
  if (sorted.every((o, i) => o === options[i])) return false;
  // Re-append in order, after any non-option children (none in practice).
  sorted.forEach(o => parent.appendChild(o));
  return true;
}

export function sortDropdown(el) {
  if (!el || !el.isConnected || el.closest('[data-keep-order]')) return;
  const value = el.tagName === 'SELECT' && !el.multiple ? el.value : null;
  let moved = sortChildren(el);
  el.querySelectorAll(':scope > optgroup').forEach(g => { moved = sortChildren(g) || moved; });
  if (moved && value !== null && el.value !== value) el.value = value;
}

const LISTS = 'select, datalist';

export function startSortingDropdowns(root = document.body) {
  if (typeof window === 'undefined' || !root || !window.MutationObserver) return () => {};
  const pending = new Set();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const lists = Array.from(pending);
    pending.clear();
    lists.forEach(sortDropdown);
  };
  const queue = el => {
    if (!el) return;
    pending.add(el);
    if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
  };
  // `deep`: also the lists inside the node (one just added to the page).
  const visit = (node, deep) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return;
    const list = el.closest(LISTS);
    if (list) queue(list);
    if (deep && node.nodeType === 1) node.querySelectorAll(LISTS).forEach(queue);
  };
  const observer = new MutationObserver(mutations => {
    for (const m of mutations) {
      visit(m.target, false);
      if (m.type === 'childList') m.addedNodes.forEach(n => visit(n, true));
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['label', 'value'] });
  root.querySelectorAll(LISTS).forEach(queue);
  // A language switch changes <html lang> and so the collation order.
  const langObserver = new MutationObserver(() => document.querySelectorAll(LISTS).forEach(queue));
  langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return () => { observer.disconnect(); langObserver.disconnect(); };
}
