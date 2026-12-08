/**
 * Times the server records (created_at, completed_at, NOW()…) come from MySQL
 * as 'YYYY-MM-DD HH:MM:SS' in UTC, with no zone. Read without one, the
 * browser takes them as local time: 4 h off in Dubai. This reads them as UTC.
 * ISO strings with a zone, Date objects and plain dates pass through as before.
 * Not for times staff type in (follow-ups), which are stored as local time.
 */
const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

export function serverTime(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return v;
  const s = String(v);
  if (NAIVE.test(s)) return new Date(`${s.replace(' ', 'T')}Z`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00`);
  return new Date(s);
}

export default serverTime;
