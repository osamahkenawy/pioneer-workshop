/**
 * schema-check.js — at startup, says which database migrations this code
 * needs are missing.
 *
 * Client feedback (18 Nov 2026), points 1 and 2: the 16 Nov code went live
 * before its migrations, so the customer list query (which reads
 * customer_entities) failed on every call. The work order form showed an
 * empty customer list and the entity names were missing, with nothing in
 * the logs. Now the API logs, at start, each missing table, column or
 * value with the migration file that adds it. It never changes anything.
 */
import { query } from './database.js';

/** What the code needs, newest last: [migration file, check]. */
const NEEDED = [
  ['20261112_enquiry_fields.sql', { column: ['enquiries', 'emirate'] }],
  ['20261112_enquiry_fields.sql', { column: ['enquiries', 'vehicle_make'] }],
  ['20261112_job_tasks_skills.sql', { table: 'job_card_tasks' }],
  ['20261112_job_tasks_skills.sql', { column: ['mechanics', 'skills'] }],
  ['20261112_job_tasks_skills.sql', { column: ['mechanics', 'badge_code'] }],
  ['20261112_staff_subcategory.sql', { enumValue: ['customers', 'customer_subcategory', 'staff'] }],
  ['20261112_supplementary_estimates.sql', { table: 'estimate_consents' }],
  ['20261112_supplementary_estimates.sql', { column: ['service_estimates', 'kind'] }],
  ['20261112_technical_report_share.sql', { column: ['technical_inspections', 'share_token'] }],
  ['20261116_customer_entities.sql', { table: 'customer_entities' }],
  ['20261116_customer_entities.sql', { column: ['customers', 'entity_id'] }],
  ['20261118_feedback.sql', { column: ['estimate_lines', 'is_fixed_fee'] }],
  ['20261123_integration_messages.sql', { table: 'integration_messages' }],
  ['20261123_integrations_hub.sql', { table: 'integration_connectors' }],
  ['20261123_channel_inbox.sql', { table: 'channel_conversations' }],
  ['20261123_channel_inbox.sql', { table: 'channel_messages' }],
  ['20261123_channel_inbox.sql', { enumValue: ['enquiries', 'contact_method', 'social'] }],
  ['20261123_capacity.sql', { table: 'technician_leave' }],
  ['20261130_job_part_type.sql', { column: ['estimate_lines', 'part_type'] }],
  ['20261130_hr.sql', { table: 'hr_positions' }],
  ['20261130_hr.sql', { table: 'hr_transfers' }],
  ['20261130_hr.sql', { table: 'hr_attendance' }],
  ['20261127_feedback.sql', { column: ['customer_entities', 'advisor_user_id'] }],
  ['20261127_feedback.sql', { table: 'customer_entity_contacts' }],
  ['20261127_feedback.sql', { column: ['work_orders', 'service_advisor_id'] }],
  ['20261127_feedback.sql', { column: ['work_orders', 'vehicle_received_at'] }],
  ['20261127_feedback.sql', { column: ['job_cards', 'converted_at'] }],
  ['20261127_feedback.sql', { column: ['job_cards', 'stopped_at_inspection_at'] }],
  ['20261127_feedback.sql', { column: ['technical_inspections', 'inspection_method'] }],
  ['20261127_feedback.sql', { column: ['service_estimates', 'terms_accepted_at'] }],
  ['20261127_feedback.sql', { column: ['invoices', 'approval_token'] }],
  ['20261127_feedback.sql', { column: ['gate_passes', 'issued_by'] }],
  ['20261207_complaint_confirmation.sql', { column: ['disputes', 'customer_confirmed_via'] }],
  ['20261207_digital_inspection.sql', { table: 'dvi_uploads' }],
  ['20261208_website_bookings.sql', { enumValue: ['appointments', 'source', 'website'] }],
  ['20261208_website_bookings.sql', { column: ['appointments', 'external_reference'] }],
  ['20261208_website_bookings.sql', { column: ['appointments', 'service_mode'] }],
  ['20261209_customer_name_history.sql', { table: 'customer_name_changes' }],
  ['20261209_qc_method.sql', { column: ['qc_checklists', 'qc_method'] }],
  ['20261209_nav_seen.sql', { table: 'nav_seen' }],
  ['20261209_customer_email_history.sql', { column: ['customer_name_changes', 'field'] }],
];

/** The missing items, as "file: what" lines (empty when the database is up to date). */
export async function missingMigrations() {
  const tables = new Set((await query(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()')).map(r => r.t));
  const cols = new Map((await query(
    'SELECT table_name AS t, column_name AS c, column_type AS ty FROM information_schema.columns WHERE table_schema = DATABASE()'))
    .map(r => [`${r.t}.${r.c}`, String(r.ty || '')]));
  const out = [];
  for (const [file, need] of NEEDED) {
    if (need.table && !tables.has(need.table)) out.push(`${file}: table ${need.table}`);
    if (need.column && !cols.has(need.column.join('.'))) out.push(`${file}: column ${need.column.join('.')}`);
    if (need.enumValue) {
      const [t, c, v] = need.enumValue;
      const ty = cols.get(`${t}.${c}`);
      if (!ty || !ty.includes(`'${v}'`)) out.push(`${file}: value '${v}' in ${t}.${c}`);
    }
  }
  return [...new Set(out)];
}

/** Logs the result once; never throws. */
export async function logSchemaCheck() {
  try {
    const missing = await missingMigrations();
    if (!missing.length) { console.log('✅ Database schema up to date'); return; }
    console.error(`❌ DATABASE MIGRATIONS MISSING (${missing.length}) — run these files in src/migrations/ before using the app:`);
    for (const m of missing) console.error(`   - ${m}`);
  } catch (e) {
    console.error('Schema check failed:', e.message);
  }
}
