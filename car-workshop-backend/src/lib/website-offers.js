/**
 * Website offers (13 Dec 2026): the offers on pioneeruae.com/offers.
 *
 * Kept by managers on Customers → Offers (routes/offers.js), read by the
 * website through GET /api/v1/offers (routes/api-v1-bookings.js). An offer is
 * on the website when it is active and today (Dubai) is inside its optional
 * start and end dates. A website booking may name its offer (`offer`: slug).
 */
import config from '../config.js';
import { query } from './database.js';
import { dubaiNow, dubaiIso, serviceByCode } from './website-bookings.js';

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 'YYYY-MM-DD' from a DATE column (mysql2 may hand back a Date at local midnight). */
export const ymd = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** A full URL for an image path, so the website can load it from here. */
export function absoluteImage(url) {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  const base = String(config.frontendUrl || '').replace(/\/+$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

export function parseCodes(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; }
}

/** live | scheduled | ended | hidden, on `today` (Dubai). */
export function offerState(o, today = dubaiNow().date) {
  if (!o.is_active) return 'hidden';
  const s = ymd(o.starts_on); const e = ymd(o.ends_on);
  if (s && today < s) return 'scheduled';
  if (e && today > e) return 'ended';
  return 'live';
}

const num = v => (v === null || v === undefined ? null : Number(v));

/** What the website gets for one offer: both languages, or one when `lang` is given. */
export function publicOffer(o, lang = null) {
  const codes = parseCodes(o.service_codes);
  const price = num(o.price_aed); const was = num(o.was_price_aed);
  const pick = (en, ar) => (lang === 'ar' ? (ar || en) : lang === 'en' ? en : { en, ar: ar || null });
  const ctaDefault = o.cta_type === 'link' ? ['Learn more', 'اعرف المزيد'] : ['Book this offer', 'احجز هذا العرض'];
  return {
    slug: o.slug,
    title: pick(o.title_en, o.title_ar),
    tag: o.tag_en || o.tag_ar ? pick(o.tag_en, o.tag_ar) : null,
    description: o.description_en || o.description_ar ? pick(o.description_en, o.description_ar) : null,
    terms: o.terms_en || o.terms_ar ? pick(o.terms_en, o.terms_ar) : null,
    image_url: absoluteImage(o.image_url),
    price: price === null ? null : {
      amount_aed: price,
      was_aed: was !== null && was > price ? was : null,
      discount_percent: was !== null && was > price ? Math.round((1 - price / was) * 100) : null,
      vat_included: true,
    },
    cta: {
      type: o.cta_type,
      label: pick(o.cta_label_en || ctaDefault[0], o.cta_label_ar || ctaDefault[1]),
      url: o.cta_type === 'link' ? (o.cta_url || null) : null,
      services: o.cta_type === 'book' ? codes.filter(c => serviceByCode(c)) : [],
    },
    starts_on: ymd(o.starts_on),
    ends_on: ymd(o.ends_on),
    sort_order: o.sort_order,
    updated_at: dubaiIso(o.updated_at),
  };
}

/** The offers on the website now, in the managers' order. */
export async function liveOffers(workshopId) {
  const today = dubaiNow().date;
  return query(
    `SELECT * FROM website_offers
      WHERE workshop_id = ? AND is_active = 1
        AND (starts_on IS NULL OR starts_on <= ?) AND (ends_on IS NULL OR ends_on >= ?)
      ORDER BY sort_order ASC, id ASC`, [workshopId, today, today]);
}

/** One live offer by slug, or null. */
export async function liveOfferBySlug(workshopId, slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(s)) return null;
  const today = dubaiNow().date;
  const [o] = await query(
    `SELECT * FROM website_offers
      WHERE workshop_id = ? AND slug = ? AND is_active = 1
        AND (starts_on IS NULL OR starts_on <= ?) AND (ends_on IS NULL OR ends_on >= ?)`, [workshopId, s, today, today]);
  return o || null;
}
