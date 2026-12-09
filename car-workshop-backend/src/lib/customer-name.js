/**
 * customer-name.js — the customer's latest name, and the history of it
 * (client request, 9 Dec 2026).
 *
 * A customer on file comes back from the website under another name: the
 * phone was registered as "Osamah", the booking says "Ahmed". The record now
 * takes the latest name, and the change is kept in customer_name_changes
 * (migration 20261209_customer_name_history.sql), which Customer 360 shows on
 * the customer's history as "Name changed: Osamah → Ahmed".
 *
 * Only when the PHONE matches. An e-mail alone can be shared (a family or
 * an office address), so a match on e-mail alone doesn't change the name.
 * Only on an individual: a business or fleet account is a company name, and
 * whoever calls for it is a contact, not a new name for the company.
 */
import { query } from './database.js';

const via = conn => (conn ? async (sql, params = []) => (await conn.query(sql, params))[0] : query);

const tidy = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 255);
const same = (a, b) => tidy(a).toLowerCase() === tidy(b).toLowerCase();
// Names a form fills in when it has none: never a reason to rename anyone.
const PLACEHOLDER = /^(customer|guest|unknown|n\/?a|none|test|-+|\.+)$/i;
const phoneTail = s => String(s ?? '').replace(/\D/g, '').slice(-9);

/** Records a name change on the customer's history. Never throws. */
export async function recordNameChange({ workshopId, customerId, oldName, newName, source, reference = null, userId = null }, { conn = null } = {}) {
  if (!customerId || same(oldName, newName) || !tidy(newName)) return;
  try {
    await via(conn)(
      `INSERT INTO customer_name_changes (workshop_id, customer_id, old_name, new_name, source, reference, changed_by)
       VALUES (?,?,?,?,?,?,?)`,
      [workshopId, customerId, tidy(oldName) || null, tidy(newName), String(source || 'other').slice(0, 40),
       reference ? String(reference).slice(0, 100) : null, userId || null]);
  } catch (e) {
    // The change itself is made; only its history line is lost (e.g. the
    // migration has not run yet).
    console.error('[customer-name] history not recorded:', e.message);
  }
}

/**
 * Gives the customer the name that just came in, when it differs and the
 * phone it came with is the customer's phone. Records the change.
 *
 * `at`: when that name was given (an enquiry's created_at). A name older than
 * the customer's last name change is not taken: converting last week's
 * enquiry must not put back the name today's booking replaced.
 *
 * @returns {Promise<boolean>} true when the name was changed.
 */
export async function takeLatestName({ workshopId, customerId, name, phone, email = null, source, reference = null, userId = null, at = null }, { conn = null } = {}) {
  // The e-mail that came with it too (9 Dec 2026: "the email while sending
  // the estimate still showed the old email — overwrite it").
  if (email) await takeLatestEmail({ workshopId, customerId, email, phone, source, reference, userId, at }, { conn });
  const newName = tidy(name);
  if (!customerId || !newName || newName.length < 2 || PLACEHOLDER.test(newName)) return false;
  const tail = phoneTail(phone);
  if (tail.length < 9) return false;
  try {
    const q = via(conn);
    const [c] = await q('SELECT id, full_name, phone, type FROM customers WHERE id = ? AND workshop_id = ?', [customerId, workshopId]);
    if (!c || (c.type && c.type !== 'individual')) return false;
    if (phoneTail(c.phone) !== tail) return false;
    if (same(c.full_name, newName)) return false;
    if (at) {
      const [later] = await q('SELECT id FROM customer_name_changes WHERE workshop_id = ? AND customer_id = ? AND created_at > ? LIMIT 1',
        [workshopId, c.id, at instanceof Date ? at : new Date(at)]).catch(() => []);
      if (later) return false;
    }
    await q('UPDATE customers SET full_name = ? WHERE id = ? AND workshop_id = ?', [newName, c.id, workshopId]);
    await recordNameChange({ workshopId, customerId: c.id, oldName: c.full_name, newName, source, reference, userId }, { conn });
    return true;
  } catch (e) {
    // A booking or enquiry must never fail over the customer's name.
    console.error('[customer-name] rename failed:', e.message);
    return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Gives the customer the e-mail that just came in, on the same rule as the
 * name: the phone it came with is the customer's phone (an e-mail alone
 * proves nothing). Any customer type: a company's booking contact's e-mail
 * is where its estimates should go. Recorded on the history (field 'email').
 * Never throws. @returns {Promise<boolean>} true when it was changed.
 */
export async function takeLatestEmail({ workshopId, customerId, email, phone, source, reference = null, userId = null, at = null }, { conn = null } = {}) {
  const next = String(email ?? '').trim().toLowerCase().slice(0, 190);
  if (!customerId || !EMAIL_RE.test(next)) return false;
  const tail = phoneTail(phone);
  if (tail.length < 9) return false;
  try {
    const q = via(conn);
    const [c] = await q('SELECT id, email, phone FROM customers WHERE id = ? AND workshop_id = ?', [customerId, workshopId]);
    if (!c || phoneTail(c.phone) !== tail) return false;
    if (String(c.email || '').trim().toLowerCase() === next) return false;
    if (at) {
      const [later] = await q(`SELECT id FROM customer_name_changes WHERE workshop_id = ? AND customer_id = ? AND field = 'email' AND created_at > ? LIMIT 1`,
        [workshopId, c.id, at instanceof Date ? at : new Date(at)]).catch(() => []);
      if (later) return false;
    }
    await q('UPDATE customers SET email = ? WHERE id = ? AND workshop_id = ?', [next, c.id, workshopId]);
    try {
      await q(`INSERT INTO customer_name_changes (workshop_id, customer_id, field, old_name, new_name, source, reference, changed_by)
               VALUES (?,?,?,?,?,?,?,?)`,
        [workshopId, c.id, 'email', c.email || null, next, String(source || 'other').slice(0, 40),
         reference ? String(reference).slice(0, 100) : null, userId || null]);
    } catch (e) { console.error('[customer-name] email history not recorded:', e.message); }
    return true;
  } catch (e) {
    console.error('[customer-name] email update failed:', e.message);
    return false;
  }
}
