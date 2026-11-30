/**
 * integration-log.js — one log of every message exchanged with an outside system
 * (table integration_messages; Integrations hub, WS2 demo, 23 Nov 2026).
 *
 * Every connector writes here — inbound (a WhatsApp message, an ADNOC fleet service
 * request) and outbound (an invoice posted to ADNOC ERP, a TAMM ownership check, a
 * purchase request to a parts vendor) — so the hub can show the message log, the
 * monitoring (success rate, latency, failures to retry) and each record's history.
 *
 * sandbox: true while the connector runs without real credentials (simulated traffic).
 * Never throws: logging must not break the business action it records.
 */
import { execute, query } from './database.js';

const STATUSES = ['success', 'failed', 'pending', 'retrying'];
const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));

/** Records one message. Returns its id, or null when it could not be written. */
export async function logIntegrationMessage({
  workshopId, connector, direction, event, reference = null, status = 'success', attempts = 1,
  latencyMs = null, error = null, payload = null, response = null, sandbox = true,
}) {
  try {
    if (!workshopId || !connector || !['in', 'out'].includes(direction) || !event) return null;
    const r = await execute(
      `INSERT INTO integration_messages (workshop_id, connector, direction, event, reference, status, attempts, latency_ms, error, payload, response, sandbox)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [workshopId, String(connector).slice(0, 40), direction, String(event).slice(0, 80), reference ? String(reference).slice(0, 120) : null,
        STATUSES.includes(status) ? status : 'success', Math.max(1, Number(attempts) || 1), latencyMs == null ? null : Math.round(latencyMs),
        error ? String(error).slice(0, 500) : null, json(payload), json(response), sandbox ? 1 : 0]);
    return r.insertId;
  } catch (err) {
    console.error('[integration-log] not recorded:', err.message);
    return null;
  }
}

/** Updates a message after a retry (status, attempts +1, error, latency, response). */
export async function updateIntegrationMessage(id, workshopId, { status, error = null, latencyMs = null, response = null }) {
  try {
    await execute(
      `UPDATE integration_messages SET status = ?, attempts = attempts + 1, error = ?, latency_ms = COALESCE(?, latency_ms), response = COALESCE(?, response)
        WHERE id = ? AND workshop_id = ?`,
      [STATUSES.includes(status) ? status : 'failed', error ? String(error).slice(0, 500) : null, latencyMs, json(response), id, workshopId]);
    const [row] = await query('SELECT * FROM integration_messages WHERE id = ? AND workshop_id = ?', [id, workshopId]);
    return row || null;
  } catch (err) {
    console.error('[integration-log] not updated:', err.message);
    return null;
  }
}
