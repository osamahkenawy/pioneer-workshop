/**
 * tokens.js — random identifiers for things a stranger must not be able to guess.
 *
 * The service-status link is unauthenticated and permanent: anyone holding it
 * sees the customer's name, address and the assigned mechanic. It was generated
 * as
 *   crypto.randomBytes(6).toString('hex')      // 48 bits
 * and, in the seeder, as
 *   Math.random().toString(36).slice(2, 12)    // not random at all
 *
 * 48 bits is enumerable by a determined attacker, and Math.random() is a
 * predictable PRNG — an attacker who observes one token can derive the sequence.
 * Both are replaced by 128 bits from the CSPRNG.
 */

import crypto from 'node:crypto';

/** Bytes of entropy in a service-status token. 16 bytes = 128 bits. */
const SERVICE_TOKEN_BYTES = 16;

/**
 * A service-status / tracking token: 32 lowercase hex characters.
 * Stored in work_orders.service_status_token (varchar(100)) and
 * pregenerated_tokens.service_status_token (widened to varchar(64) by
 * migration 20260825_widen_service_status_token.sql).
 */
export function serviceStatusToken() {
  return crypto.randomBytes(SERVICE_TOKEN_BYTES).toString('hex');
}

/** True for tokens issued before the widening — kept working, but flagged. */
export function isLegacyToken(token) {
  return typeof token === 'string' && token.length < SERVICE_TOKEN_BYTES * 2;
}

/**
 * A random suffix for an uploaded file name. These were built from
 * `Date.now()` plus Math.random(), which is guessable enough that an uploaded
 * document's URL can be found by trying nearby timestamps.
 */
export function fileSuffix() {
  return crypto.randomBytes(12).toString('hex');
}

export default serviceStatusToken;

/**
 * How long a customer's no-login link stays open after the job is finished
 * (completed or cancelled). While the job is live the link always works.
 * WS2 2A.2.4: these links used to be valid forever. Override with
 * PUBLIC_LINK_TTL_DAYS (1-365); default 30 days.
 */
export const PUBLIC_LINK_TTL_DAYS = (() => {
  const n = Number(process.env.PUBLIC_LINK_TTL_DAYS);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : 30;
})();

/**
 * True when a work order's public links have expired: the job finished more than
 * PUBLIC_LINK_TTL_DAYS ago. Takes the row's status, completed_at and cancelled_at.
 */
export function publicLinkExpired(wo, now = Date.now()) {
  if (!wo) return false;
  const ended = wo.status === 'completed' ? wo.completed_at
    : wo.status === 'cancelled' ? wo.cancelled_at : null;
  if (!ended) return false;
  const t = Date.parse(String(ended).replace(' ', 'T'));
  if (Number.isNaN(t)) return false;
  return now - t > PUBLIC_LINK_TTL_DAYS * 24 * 60 * 60 * 1000;
}
