/**
 * integration-connectors.js — the Integrations hub's connector catalogue and its sandbox
 * (WS2 "Technology & Digital Platform" demo, 23 Nov 2026).
 *
 * Pure: no database, no network. Read by lib/integrations-hub.js (settings, dispatch,
 * business events), routes/integrations-hub.js and the demo seeder
 * (scripts/demo/seed-integrations.mjs).
 *
 * Each connector says what it exchanges (events in / out and how our fields map to the
 * other system's), which settings it needs (secrets are write-only) and how its sandbox
 * behaves (latency, failure rate, the errors it can return).
 *
 * SANDBOX: until real credentials are entered and a live adapter is installed
 * (lib/integrations-hub.js LIVE_ADAPTERS), every connector answers from the simulator
 * below — realistic latency, mostly success, a few retryable failures. Nothing here
 * ever calls an external service or the internet.
 */
import crypto from 'node:crypto';

export const MODES = ['not_connected', 'sandbox', 'live'];

export const CATEGORIES = [
  { key: 'adnoc',      label: 'ADNOC systems' },
  { key: 'government', label: 'Government services' },
  { key: 'channels',   label: 'Customer channels' },
  { key: 'supply',     label: 'Supply chain' },
  { key: 'payments',   label: 'Payments & messaging' },
];

/* Field types for the settings form: text | url | select | secret (write-only). */
const f = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });

export const CONNECTORS = [
  {
    key: 'adnoc_erp',
    name: 'ADNOC ERP (SAP S/4HANA)',
    short: 'ADNOC ERP',
    category: 'adnoc',
    system: 'SAP S/4HANA — via SAP BTP Integration Suite',
    protocol: 'OData v4 / IDoc over HTTPS, OAuth 2.0 client credentials',
    description: 'Posts sales invoices to finance, raises purchase orders, and keeps customer and vehicle master data in line with the group ERP.',
    exchanges: [
      { direction: 'out', event: 'invoice.posted', label: 'Sales invoices', trigger: 'An invoice is raised (work order invoice or manual invoice)',
        mapping: [['invoices.invoice_number', 'ExternalReference'], ['customers.code', 'SoldToParty (business partner)'], ['work_orders.work_order_number', 'PurchaseOrderByCustomer'],
          ['invoices.subtotal − discount', 'NetAmount'], ['invoices.tax_amount (VAT 5%)', 'TaxAmount / TaxCode S5'], ['invoices.currency', 'TransactionCurrency'],
          ['vehicles.plate / VIN', 'YY1_VehiclePlate / YY1_VIN'], ['invoice_items', 'Items (material LABOUR / PART)']] },
      { direction: 'out', event: 'purchase_order.created', label: 'Purchase orders', trigger: 'The Store orders a part that is not on the shelf',
        mapping: [['material_requisitions.req_number', 'PurchaseRequisition external ref'], ['part_number', 'Material'], ['quantity', 'OrderQuantity'],
          ['vendor', 'Supplier'], ['job_cards.job_card_number', 'Internal order / WBS element']] },
      { direction: 'in', event: 'customer.master', label: 'Customer master data', trigger: 'Nightly delta from the ERP (and on demand)',
        mapping: [['BusinessPartner', 'customers.code'], ['OrganizationBPName1', 'customers.company_name'], ['CostCenter / entity', 'customer_entities.name'],
          ['TaxNumber1 (TRN)', 'customers.tax_exempt / TRN'], ['CreditLimit', 'customers.credit_limit']] },
      { direction: 'in', event: 'vehicle.master', label: 'Vehicle / equipment master', trigger: 'Nightly delta from the ERP',
        mapping: [['Equipment', 'vehicles.fleet_code'], ['SerialNumber', 'vehicles.vin'], ['LicensePlate', 'vehicles.plate_number'],
          ['Manufacturer / ModelNumber', 'vehicles.make / model'], ['TechnicalObjectType', 'vehicles.vehicle_type']] },
    ],
    config: [
      f('base_url', 'Integration Suite endpoint', 'url', { placeholder: 'https://<tenant>.it-cpi.cfapps.ae.hana.ondemand.com/http/pioneer', required: true }),
      f('token_url', 'OAuth token URL', 'url', { placeholder: 'https://<tenant>.authentication.ae.hana.ondemand.com/oauth/token', required: true }),
      f('client_id', 'Client ID', 'text', { required: true }),
      f('client_secret', 'Client secret', 'secret', { required: true }),
      f('company_code', 'Company code', 'text', { placeholder: 'e.g. 1000' }),
      f('sales_org', 'Sales organisation / plant', 'text', { placeholder: 'e.g. PCS1' }),
      f('profit_center', 'Profit centre', 'text', { placeholder: 'e.g. PC-PIONEER-MUS' }),
    ],
    sandbox: { latency: [260, 1350], failureRate: 0.06,
      errors: ['HTTP 504 — SAP gateway timeout', 'Posting period 11/2026 is not open for company code 1000', 'Business partner not found for SoldToParty', 'HTTP 403 — CSRF token validation failed'] },
  },
  {
    key: 'adnoc_fleet',
    name: 'ADNOC Fleet Management',
    short: 'ADNOC Fleet',
    category: 'adnoc',
    system: 'ADNOC group fleet management platform',
    protocol: 'REST (JSON) + signed webhooks',
    description: 'Fleet vehicles and their service requests come in; the job status (Steps 1–7), ETA and invoice total go back to the fleet team.',
    exchanges: [
      { direction: 'in', event: 'service_request.received', label: 'Service requests', trigger: 'A fleet coordinator books a vehicle in',
        mapping: [['request_id', 'enquiries / work_orders reference'], ['unit_no', 'vehicles.fleet_code'], ['odometer_km', 'work_orders.odometer_in'],
          ['complaint', 'work_orders.description (reported issue)'], ['priority', 'work order priority'], ['cost_centre', 'customer_entities.name']] },
      { direction: 'in', event: 'fleet.vehicle.sync', label: 'Fleet vehicles', trigger: 'Daily register sync',
        mapping: [['unit_no', 'vehicles.fleet_code'], ['plate / emirate', 'vehicles.plate_number / plate_emirate'], ['vin', 'vehicles.vin'],
          ['make / model / year', 'vehicles.make / model / year'], ['assigned_entity', 'customers.entity_id']] },
      { direction: 'out', event: 'job.status', label: 'Job status updates', trigger: 'The work order moves to its next step',
        mapping: [['work_orders.status (Steps 1–7)', 'status: received → in_progress → ready_for_collection → closed'], ['work_orders.work_order_number', 'workshop_job_ref'],
          ['estimated completion', 'eta'], ['invoices.total_amount', 'invoice_total']] },
    ],
    config: [
      f('base_url', 'Fleet API base URL', 'url', { placeholder: 'https://fleet-api.<adnoc-domain>/v1', required: true }),
      f('fleet_account_id', 'Workshop account ID', 'text', { placeholder: 'e.g. WS-PIONEER-01', required: true }),
      f('api_key', 'API key', 'secret', { required: true }),
      f('webhook_secret', 'Webhook signing secret', 'secret'),
    ],
    sandbox: { latency: [140, 720], failureRate: 0.04,
      errors: ['HTTP 429 — rate limit reached, retry after 30 s', 'Unit not found in the fleet register', 'HTTP 502 — upstream unavailable'] },
  },
  {
    key: 'tamm',
    name: 'TAMM — vehicle registration',
    short: 'TAMM',
    category: 'government',
    system: 'Abu Dhabi Government services (TAMM) — ITC vehicle registry',
    protocol: 'REST via the government partner gateway, OAuth 2.0',
    description: 'Checks a vehicle’s registration and ownership: registered owner, expiry, make/model — compared with the customer or fleet account on file.',
    exchanges: [
      { direction: 'out', event: 'ownership.verify', label: 'Ownership & registration check', trigger: '“Verify with TAMM” on a vehicle, and at intake',
        mapping: [['vehicles.plate_number + plate_code + plate_emirate', 'plateNo / plateCode / plateSource'], ['vehicles.vin', 'chassisNo'],
          ['← ownerName / ownerType', 'compared with the customer / fleet account'], ['← registrationExpiry', 'registration status'],
          ['← make / model / year', 'compared with vehicles.make / model / year'], ['← mortgage', 'lien flag']] },
    ],
    config: [
      f('gateway_url', 'Gateway URL', 'url', { placeholder: 'https://api.<gov-gateway>/tamm/vehicles/v2', required: true }),
      f('partner_code', 'Partner / entity code', 'text', { required: true }),
      f('client_id', 'Client ID', 'text', { required: true }),
      f('client_secret', 'Client secret', 'secret', { required: true }),
    ],
    sandbox: { latency: [420, 1500], failureRate: 0.03, errors: ['HTTP 503 — TAMM service temporarily unavailable', 'HTTP 504 — registry timeout'] },
  },
  {
    key: 'meta_whatsapp',
    name: 'WhatsApp Business',
    short: 'WhatsApp',
    category: 'channels',
    system: 'Meta WhatsApp Business Platform (Cloud API)',
    protocol: 'Graph API + webhooks',
    description: 'Customer messages land in the inbox; estimates, job updates and collection calls go out as templates.',
    exchanges: [
      { direction: 'in', event: 'message.received', label: 'Incoming messages', trigger: 'A customer writes to the workshop number',
        mapping: [['from (wa_id)', 'customers.phone'], ['text / media', 'inbox conversation'], ['context.id', 'reply thread']] },
      { direction: 'out', event: 'message.send', label: 'Templates & replies', trigger: 'Estimate shared, job ready, staff reply',
        mapping: [['customers.phone', 'to'], ['template (estimate_ready, vehicle_ready …)', 'template.name'], ['work order / estimate link', 'template parameters']] },
      { direction: 'in', event: 'message.status', label: 'Delivery receipts', trigger: 'Sent → delivered → read',
        mapping: [['statuses[].status', 'message delivery state']] },
    ],
    config: [
      f('phone_number_id', 'Phone number ID', 'text', { required: true }),
      f('waba_id', 'WhatsApp Business account ID', 'text', { required: true }),
      f('access_token', 'Permanent access token', 'secret', { required: true }),
      f('app_secret', 'App secret (webhook signature)', 'secret'),
      f('verify_token', 'Webhook verify token', 'secret'),
    ],
    sandbox: { latency: [90, 480], failureRate: 0.03, errors: ['(#131047) Re-engagement message — 24 h window closed', 'HTTP 400 — template parameter count mismatch'] },
  },
  {
    key: 'meta_instagram',
    name: 'Instagram Messaging',
    short: 'Instagram',
    category: 'channels',
    system: 'Meta Instagram Messaging API',
    protocol: 'Graph API + webhooks',
    description: 'Direct messages to the workshop’s Instagram account arrive in the inbox and are answered from it.',
    exchanges: [
      { direction: 'in', event: 'message.received', label: 'Direct messages', trigger: 'A customer sends a DM',
        mapping: [['sender.id (IGSID)', 'inbox contact'], ['message.text', 'inbox conversation']] },
      { direction: 'out', event: 'message.send', label: 'Replies', trigger: 'Staff reply from the inbox',
        mapping: [['inbox reply', 'message.text'], ['IGSID', 'recipient.id']] },
    ],
    config: [
      f('ig_account_id', 'Instagram professional account ID', 'text', { required: true }),
      f('page_id', 'Linked Facebook Page ID', 'text', { required: true }),
      f('access_token', 'Page access token', 'secret', { required: true }),
    ],
    sandbox: { latency: [110, 520], failureRate: 0.03, errors: ['HTTP 400 — outside the 7-day messaging window'] },
  },
  {
    key: 'meta_facebook',
    name: 'Facebook Messenger',
    short: 'Messenger',
    category: 'channels',
    system: 'Meta Messenger Platform',
    protocol: 'Graph API + webhooks',
    description: 'Messages to the workshop’s Facebook Page arrive in the inbox and are answered from it.',
    exchanges: [
      { direction: 'in', event: 'message.received', label: 'Page messages', trigger: 'A customer messages the Page',
        mapping: [['sender.id (PSID)', 'inbox contact'], ['message.text', 'inbox conversation']] },
      { direction: 'out', event: 'message.send', label: 'Replies', trigger: 'Staff reply from the inbox',
        mapping: [['inbox reply', 'message.text'], ['PSID', 'recipient.id']] },
    ],
    config: [
      f('page_id', 'Facebook Page ID', 'text', { required: true }),
      f('page_access_token', 'Page access token', 'secret', { required: true }),
      f('app_secret', 'App secret (webhook signature)', 'secret'),
    ],
    sandbox: { latency: [110, 520], failureRate: 0.03, errors: ['HTTP 400 — outside the standard messaging window'] },
  },
  {
    key: 'website',
    name: 'Website & mobile app bookings',
    short: 'Website & app',
    category: 'channels',
    builtin: true,
    system: 'Pioneer public API (/api/public, /api/v1) — built in',
    protocol: 'REST (JSON), API keys (X-API-Key) + outbound webhooks',
    description: 'Online bookings, enquiries and service-status lookups from the website and app. Already live: managed with API keys and webhooks.',
    exchanges: [
      { direction: 'in', event: 'booking.created', label: 'Online bookings', trigger: 'A customer books on the website or app',
        mapping: [['name / phone / e-mail', 'customers'], ['plate / make / model', 'vehicles'], ['preferred slot', 'appointments.scheduled_at'], ['service', 'appointments.service_type']] },
      { direction: 'in', event: 'enquiry.created', label: 'Enquiries (POST /api/v1/enquiries)', trigger: 'Website contact form',
        mapping: [['name / phone', 'enquiries.customer'], ['message', 'enquiries.description']] },
      { direction: 'in', event: 'message.received', label: 'Website chat → inbox', trigger: 'A visitor writes from the website or app',
        mapping: [['name / phone / e-mail', 'inbox contact'], ['message', 'inbox conversation']] },
      { direction: 'out', event: 'work_order.*', label: 'Status webhooks', trigger: 'Work order events (Settings → Webhooks)',
        mapping: [['work_orders.status', 'event name (work_order.received … closed)'], ['tracking link', 'payload.tracking_url']] },
    ],
    config: [],
    links: [{ label: 'API keys', to: '/api-keys' }, { label: 'Webhooks & delivery log', to: '/api-keys' }],
    sandbox: { latency: [40, 220], failureRate: 0.01, errors: ['HTTP 422 — slot no longer available'] },
  },
  {
    key: 'parts_vendor',
    name: 'Parts vendors — supplier catalogue',
    short: 'Parts vendors',
    category: 'supply',
    system: 'Approved parts suppliers (catalogue & ordering APIs)',
    protocol: 'REST (JSON) per supplier, normalised by the hub',
    description: 'Live stock, price and ETA from approved suppliers for a part line; purchase requests go straight to the chosen vendor.',
    exchanges: [
      { direction: 'out', event: 'stock.check', label: 'Stock, price & ETA', trigger: '“Check vendors” on a Store line',
        mapping: [['part_number / description', 'sku / search'], ['quantity', 'qty'], ['← stock / unit_price / eta', 'quotes per vendor']] },
      { direction: 'out', event: 'purchase_request', label: 'Purchase requests', trigger: 'A material requisition (MRN) is raised, or the Store sends one to a vendor',
        mapping: [['material_requisitions.req_number', 'pr_reference'], ['job_cards.job_card_number', 'job_reference'], ['lines (part, qty)', 'lines[]'], ['workshop', 'deliver_to']] },
      { direction: 'in', event: 'order.confirmation', label: 'Order confirmations', trigger: 'The vendor accepts or changes the ETA',
        mapping: [['vendor_order_no', 'requisition line note'], ['confirmed_eta', 'material_requisition_items.expected_date']] },
    ],
    config: [
      f('vendors', 'Approved vendors', 'text', { placeholder: 'Comma-separated vendor codes' }),
      f('base_url', 'Catalogue gateway URL', 'url', { placeholder: 'https://parts-gw.example/v2' }),
      f('api_key', 'API key', 'secret', { required: true }),
    ],
    sandbox: { latency: [180, 900], failureRate: 0.05, errors: ['HTTP 504 — vendor catalogue timeout', 'Vendor rejected the request: account on credit hold', 'HTTP 409 — duplicate purchase request reference'] },
  },
  {
    key: 'payments',
    name: 'Payment gateway',
    short: 'Payments',
    category: 'payments',
    system: 'Card payment gateway (payment links, card-on-file, refunds)',
    protocol: 'REST + signed webhooks',
    description: 'Payment links for invoices go out by WhatsApp / SMS; captured payments come back and settle the invoice.',
    exchanges: [
      { direction: 'out', event: 'payment_link.created', label: 'Payment links', trigger: 'Invoice ready for payment',
        mapping: [['invoices.invoice_number', 'merchantOrderReference'], ['invoices.total_amount', 'amount (fils)'], ['customers.phone / e-mail', 'billing contact']] },
      { direction: 'in', event: 'payment.captured', label: 'Payments captured', trigger: 'Customer pays the link',
        mapping: [['orderReference', 'invoice payment record'], ['amount', 'amount_paid'], ['card scheme / last 4', 'payment method']] },
      { direction: 'out', event: 'refund.requested', label: 'Refunds', trigger: 'A refund is approved',
        mapping: [['refunds.amount', 'amount'], ['original capture', 'paymentReference']] },
    ],
    config: [
      f('provider', 'Provider', 'select', { options: ['N-Genius (Network International)', 'Checkout.com', 'Stripe', 'Other'] }),
      f('merchant_id', 'Merchant / outlet ID', 'text', { required: true }),
      f('api_key', 'API key', 'secret', { required: true }),
      f('webhook_secret', 'Webhook signing secret', 'secret'),
    ],
    sandbox: { latency: [180, 820], failureRate: 0.03, errors: ['HTTP 402 — card declined by issuer', 'HTTP 504 — acquirer timeout'] },
  },
  {
    key: 'sms_email',
    name: 'SMS & e-mail',
    short: 'SMS & e-mail',
    category: 'payments',
    system: 'SMS gateway and SMTP relay',
    protocol: 'HTTPS (SMS) / SMTP (TLS)',
    description: 'Job updates, OTPs, reminders and survey invitations by SMS and e-mail, with delivery receipts.',
    exchanges: [
      { direction: 'out', event: 'sms.sent', label: 'SMS', trigger: 'Job updates, reminders, OTP',
        mapping: [['customers.phone', 'to (E.164)'], ['notification template', 'text'], ['sender ID', 'from']] },
      { direction: 'out', event: 'email.sent', label: 'E-mail', trigger: 'Invoices, estimates, surveys',
        mapping: [['customers.email', 'to'], ['template', 'subject / html'], ['PDF', 'attachment']] },
      { direction: 'out', event: 'message.send', label: 'Inbox replies (phone / e-mail)', trigger: 'Staff reply from the inbox',
        mapping: [['inbox reply', 'SMS text / e-mail body'], ['contact phone / e-mail', 'to']] },
      { direction: 'in', event: 'delivery.receipt', label: 'Delivery receipts', trigger: 'Carrier / relay callback',
        mapping: [['message id', 'notification log'], ['status', 'delivered / failed']] },
    ],
    config: [
      f('sms_provider', 'SMS provider', 'select', { options: ['e& (Etisalat) bulk SMS', 'du bulk SMS', 'Twilio', 'Other'] }),
      f('sms_sender_id', 'SMS sender ID', 'text', { placeholder: 'e.g. PIONEER' }),
      f('sms_api_key', 'SMS API key', 'secret'),
      f('smtp_host', 'SMTP host', 'text', { placeholder: 'smtp.example.com' }),
      f('smtp_user', 'SMTP user', 'text'),
      f('smtp_password', 'SMTP password', 'secret'),
    ],
    sandbox: { latency: [60, 380], failureRate: 0.04, errors: ['Undeliverable: handset switched off', 'SMTP 550 — mailbox unavailable', 'Sender ID not registered with TDRA'] },
  },
];

export const CONNECTOR_KEYS = CONNECTORS.map(c => c.key);
export const connectorByKey = key => CONNECTORS.find(c => c.key === key) || null;
/** Settings fields that are secrets (write-only). */
export const secretFields = conn => (conn?.config || []).filter(x => x.type === 'secret').map(x => x.key);

// ── Randomness ─────────────────────────────────────────────────────────────
/** A stable non-negative integer from any string (sha256). */
export function hashInt(str) {
  return parseInt(crypto.createHash('sha256').update(String(str)).digest('hex').slice(0, 8), 16);
}
/** Seeded PRNG (mulberry32) — the seeder uses one so a re-run gives the same history. */
export function makeRng(seed) {
  let a = typeof seed === 'number' ? seed >>> 0 : hashInt(seed);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];
const between = (rng, lo, hi) => Math.round(lo + rng() * (hi - lo));
const money = n => Math.round(Number(n || 0) * 100) / 100;
const pad = (n, w) => String(n).padStart(w, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// ── Sandbox call ───────────────────────────────────────────────────────────
/** Latency for one sandbox call (skewed towards the fast end, with a tail). */
export function sandboxLatency(conn, rng = Math.random) {
  const [lo, hi] = conn?.sandbox?.latency || [100, 600];
  const r = rng();
  return Math.round(lo + (hi - lo) * r * r);
}

/**
 * Outcome of one sandbox call: success most of the time, otherwise one of the
 * connector's realistic errors. `failureRate` overrides the connector's.
 */
export function sandboxOutcome(conn, rng = Math.random, { failureRate } = {}) {
  const rate = failureRate ?? conn?.sandbox?.failureRate ?? 0.04;
  const latencyMs = sandboxLatency(conn, rng);
  if (rng() < rate) return { ok: false, latencyMs, error: pick(rng, conn?.sandbox?.errors || ['HTTP 503 — service unavailable']) };
  return { ok: true, latencyMs };
}

/** The sandbox's answer to an outbound message, by event (payload = what we sent). */
export function sandboxResponse(connKey, event, payload = {}, rng = Math.random) {
  const n = digits => pad(Math.floor(rng() * 10 ** digits), digits);
  switch (`${connKey}:${event}`) {
    case 'adnoc_erp:invoice.posted':
      return { d: { BillingDocument: `90${n(8)}`, AccountingDocument: `14${n(8)}`, FiscalYear: String(new Date().getFullYear()), CompanyCode: payload.CompanyCode || '1000', Status: 'POSTED' } };
    case 'adnoc_erp:purchase_order.created':
      return { d: { PurchaseOrder: `45${n(8)}`, PurchaseRequisition: `10${n(8)}`, ReleaseStatus: 'RELEASED' } };
    case 'adnoc_fleet:job.status':
      return { accepted: true, fleet_request_status: payload.status || 'in_progress', updated_at: new Date().toISOString() };
    case 'tamm:ownership.verify':
      return { result: 'record_found' };
    case 'parts_vendor:stock.check':
      return { quotes: (payload.vendors || []).length || 3 };
    case 'parts_vendor:purchase_request': {
      const eta = ymd(addDays(new Date(), between(rng, 0, 3)));
      return { accepted: true, vendor_order_no: `PR-${n(6)}`, confirmed_eta: eta, lines: (payload.lines || []).map(l => ({ part_number: l.part_number || null, qty: l.quantity || 1, eta })) };
    }
    case 'payments:payment_link.created':
      return { orderReference: crypto.randomUUID(), paymentLink: 'https://sandbox-pay.invalid/l/' + n(10), state: 'STARTED' };
    case 'payments:refund.requested':
      return { refundReference: crypto.randomUUID(), state: 'REFUND_REQUESTED' };
    case 'sms_email:sms.sent':
      return { message_id: `SM${n(10)}`, segments: 1, status: 'accepted' };
    case 'sms_email:email.sent':
      return { message_id: `<${n(12)}@relay.sandbox.invalid>`, status: 'queued' };
    case 'meta_whatsapp:message.send':
    case 'meta_instagram:message.send':
    case 'meta_facebook:message.send':
    case 'website:message.send':
    case 'sms_email:message.send':
      return { messages: [{ id: `wamid.${crypto.randomBytes(10).toString('hex')}` }] };
    default:
      return { ok: true };
  }
}

/** Test-connection handshake text for a connector in sandbox mode. */
export function sandboxHandshake(conn, missing = []) {
  const steps = {
    adnoc_erp: 'OAuth token issued · $metadata of API_BILLING_DOCUMENT_SRV read · company code reachable',
    adnoc_fleet: 'API key accepted · /v1/units?limit=1 answered · webhook endpoint registered',
    tamm: 'Partner token issued · registry ping answered',
    meta_whatsapp: 'Graph API /phone_numbers answered · webhook subscription active',
    meta_instagram: 'Graph API /me answered · messaging permission granted',
    meta_facebook: 'Page token valid · webhook subscription active',
    parts_vendor: '3 vendor catalogues answered (sandbox vendors)',
    payments: 'Merchant credentials accepted · test order created and voided',
    sms_email: 'SMS balance read · SMTP EHLO/STARTTLS accepted',
    website: 'Public API and webhooks answering',
  }[conn.key] || 'Endpoint answered';
  return `Sandbox: ${steps}.${missing.length ? ` Not filled yet (needed before Live): ${missing.join(', ')}.` : ''}`;
}

// ── Sample traffic (the "Generate sandbox traffic" action and the demo seeder) ──
const FIRST = ['Ahmed', 'Mohammed', 'Fatima', 'Omar', 'Aisha', 'Khalid', 'Mariam', 'Rashid', 'Noura', 'Saeed', 'Hamdan', 'Layla', 'Yousef', 'Salem', 'Huda'];
const LAST = ['Al Mansoori', 'Al Hammadi', 'Al Ketbi', 'Al Nuaimi', 'Al Shamsi', 'Al Dhaheri', 'Al Mazrouei', 'Al Hosani', 'Al Suwaidi', 'Al Falasi'];
const FLEET_UNITS = ['ADF-1043', 'ADF-1187', 'ADF-2210', 'ADF-2264', 'ADF-3019', 'ADF-3342', 'ADF-4105', 'ADF-4471', 'ADF-5150', 'ADF-5523'];
const COMPLAINTS = ['Service due — 40,000 km', 'AC not cooling', 'Brake noise front axle', 'Check-engine light on', 'Tyre replacement ×4', 'Battery weak in the morning', 'Oil leak under engine', 'Steering vibration at 100 km/h', 'Pre-registration inspection', 'Windscreen chip repair'];
const PARTS = [
  ['04152-YZZA1', 'Oil filter'], ['17801-0H050', 'Air filter element'], ['04465-0K290', 'Front brake pads'], ['87139-0K060', 'Cabin AC filter'],
  ['90919-01253', 'Spark plug'], ['28800-0T050', 'Battery 12V 70Ah'], ['48510-09T80', 'Front shock absorber'], ['16100-39466', 'Water pump assembly'],
  ['90915-YZZD4', 'Oil filter (V6)'], ['43512-0K130', 'Front brake disc'], ['13568-09130', 'Timing belt'], ['88310-0K190', 'AC compressor'],
];
const MAKES = [['Toyota', 'Land Cruiser'], ['Toyota', 'Hilux'], ['Nissan', 'Patrol'], ['Mitsubishi', 'Pajero'], ['Ford', 'Ranger'], ['Toyota', 'Camry'], ['Nissan', 'Sunny'], ['Lexus', 'LX 600']];
export const SANDBOX_VENDORS = [
  { key: 'gulf_genuine', name: 'Gulf Genuine Parts Trading', type: 'Genuine (OEM)', factor: 1.0, location: 'Abu Dhabi — Mussafah M-14', sameDay: true },
  { key: 'al_noor_oem', name: 'Al Noor OEM Supply', type: 'Genuine (OEM)', factor: 0.93, location: 'Dubai — Al Quoz 3', sameDay: false },
  { key: 'desert_line', name: 'Desert Line Auto Spares', type: 'After-market', factor: 0.66, location: 'Sharjah — Industrial Area 4', sameDay: false },
];

const plateFor = rng => `${pick(rng, ['AD', 'AD', 'AD', 'DXB', 'SHJ'])} ${between(rng, 1, 18)} ${between(rng, 10000, 99999)}`;
const phoneFor = rng => `+9715${pick(rng, ['0', '2', '5', '6'])}${pad(between(rng, 0, 9999999), 7)}`;
const nameFor = rng => `${pick(rng, FIRST)} ${pick(rng, LAST)}`;
const maskPhone = p => (p ? `${p.slice(0, 6)}•••${p.slice(-3)}` : null);

/**
 * Builds one realistic message for a connector (no database, no network).
 * ctx (optional) carries real references of the workshop so the log points at
 * its own records: { invoices: [{ invoice_number, total_amount, tax_amount, currency, customer_code }],
 * workOrders: [{ work_order_number, plate }], plates: [], requisitions: [{ req_number, job_card_number }],
 * fleetCodes: [] }.
 * Returns { direction, event, reference, payload, response } — the caller decides the outcome.
 */
export function sampleMessage(connKey, rng = Math.random, ctx = {}, at = new Date()) {
  const inv = ctx.invoices?.length ? pick(rng, ctx.invoices) : null;
  const wo = ctx.workOrders?.length ? pick(rng, ctx.workOrders) : null;
  const plate = (ctx.plates?.length && rng() < 0.85) ? pick(rng, ctx.plates) : plateFor(rng);
  const woNo = wo?.work_order_number || `WO-${ymd(at).replace(/-/g, '')}-${between(rng, 1000, 9999)}`;
  const invNo = inv?.invoice_number || `INV-${pad(between(rng, 100, 2400), 4)}`;
  const [make, model] = pick(rng, MAKES);
  const unit = ctx.fleetCodes?.length && rng() < 0.6 ? pick(rng, ctx.fleetCodes) : pick(rng, FLEET_UNITS);
  const r = (event, direction, reference, payload, response) => ({ event, direction, reference, payload, response: response ?? sandboxResponse(connKey, event, payload, rng) });

  switch (connKey) {
    case 'adnoc_erp': {
      const x = rng();
      if (x < 0.62) {
        const net = inv ? money(Number(inv.total_amount || 0) - Number(inv.tax_amount || 0)) : money(between(rng, 180, 9800));
        const tax = inv ? money(inv.tax_amount) : money(net * 0.05);
        return r('invoice.posted', 'out', invNo, {
          BillingDocumentType: 'F2', CompanyCode: '1000', SalesOrganization: 'PCS1', ExternalReference: invNo,
          SoldToParty: inv?.customer_code || pick(rng, ['ADNOC-DIST-001', 'ADNOC-OFF-014', 'CASH-CUST', 'ADNOC-LNG-007', 'FLEET-0042']),
          PurchaseOrderByCustomer: woNo, BillingDocumentDate: ymd(at), TransactionCurrency: inv?.currency || 'AED',
          NetAmount: net, TaxAmount: tax, TaxCode: tax > 0 ? 'S5' : 'E0', TotalGrossAmount: money(net + tax), YY1_VehiclePlate: wo?.plate || plate,
        });
      }
      if (x < 0.78) {
        const [pn, desc] = pick(rng, PARTS);
        const reqNo = ctx.requisitions?.length ? pick(rng, ctx.requisitions).req_number : `MR-${between(rng, 100000, 999999).toString(36).toUpperCase()}`;
        return r('purchase_order.created', 'out', reqNo, { PurchaseOrderType: 'NB', CompanyCode: '1000', Supplier: pick(rng, ['400123', '400311', '400577']),
          Items: [{ Material: pn, PurchaseOrderItemText: desc, OrderQuantity: between(rng, 1, 4), Plant: 'PCS1' }], ExternalReference: reqNo });
      }
      if (x < 0.91) {
        const n = between(rng, 3, 24);
        return r('customer.master', 'in', `BP delta ${ymd(at)}`, { source: 'S4H', object: 'A_BusinessPartner', delta_since: ymd(addDays(at, -1)), records: n,
          sample: { BusinessPartner: `ADNOC-${pick(rng, ['DIST', 'OFF', 'LNG', 'DRL'])}-${pad(between(rng, 1, 80), 3)}`, OrganizationBPName1: pick(rng, ['ADNOC Distribution — Fleet', 'ADNOC Offshore — Logistics', 'ADNOC Drilling — Transport', 'ADNOC LNG — Site services']) } },
        { created: between(rng, 0, Math.ceil(n / 4)), updated: n, skipped: 0 });
      }
      const n = between(rng, 2, 18);
      return r('vehicle.master', 'in', `Equipment delta ${ymd(at)}`, { source: 'S4H', object: 'A_Equipment', delta_since: ymd(addDays(at, -1)), records: n,
        sample: { Equipment: `10${pad(between(rng, 0, 999999), 6)}`, LicensePlate: plate, Manufacturer: make, ModelNumber: model } },
      { created: between(rng, 0, 3), updated: n, skipped: between(rng, 0, 1) });
    }
    case 'adnoc_fleet': {
      const x = rng();
      if (x < 0.4) {
        const reqId = `FSR-${ymd(at).slice(2).replace(/-/g, '')}-${pad(between(rng, 1, 999), 3)}`;
        return r('service_request.received', 'in', reqId, { request_id: reqId, unit_no: unit, plate, make, model, odometer_km: between(rng, 8000, 240000),
          complaint: pick(rng, COMPLAINTS), priority: pick(rng, ['normal', 'normal', 'normal', 'high']), cost_centre: pick(rng, ['CC-4100 Distribution', 'CC-5230 Offshore', 'CC-6110 Drilling']) },
        { accepted: true, enquiry: `ENQ-${between(rng, 1000, 9999)}` });
      }
      if (x < 0.85) {
        const status = pick(rng, ['received', 'in_progress', 'in_progress', 'waiting_parts', 'ready_for_collection', 'closed']);
        return r('job.status', 'out', woNo, { workshop_job_ref: woNo, unit_no: unit, plate: wo?.plate || plate, status,
          eta: ymd(addDays(at, between(rng, 0, 3))), ...(status === 'closed' ? { invoice_total: money(between(rng, 250, 7800)) } : {}) });
      }
      const n = between(rng, 40, 260);
      return r('fleet.vehicle.sync', 'in', `Fleet register ${ymd(at)}`, { units: n, changed: between(rng, 0, 9), source: 'fleet-register' }, { matched: n - between(rng, 0, 4), new_vehicles: between(rng, 0, 3) });
    }
    case 'tamm': {
      const owner = rng() < 0.55 ? pick(rng, ['ADNOC Distribution', 'ADNOC Offshore', 'Al Waha Logistics LLC', 'Gulf Fleet Leasing PJSC']) : nameFor(rng);
      const ok = rng() > 0.12;
      return r('ownership.verify', 'out', plate, { plateNo: plate.split(' ').pop(), plateCode: plate.split(' ')[1], plateSource: plate.startsWith('AD') ? 'Abu Dhabi' : plate.startsWith('DXB') ? 'Dubai' : 'Sharjah' },
        { result: 'record_found', ownerName: owner, registrationExpiry: ymd(addDays(at, between(rng, -20, 380))), make, model, owner_match: ok, make_model_match: rng() > 0.06 });
    }
    case 'parts_vendor': {
      const [pn, desc] = pick(rng, PARTS);
      const x = rng();
      if (x < 0.5) {
        const qty = between(rng, 1, 4);
        return r('stock.check', 'out', pn, { part_number: pn, description: desc, quantity: qty, vendors: SANDBOX_VENDORS.map(v => v.key) },
          { quotes: vendorQuotes({ part_number: pn, description: desc, quantity: qty }, at).map(q => ({ vendor: q.vendor_key, in_stock: q.in_stock, unit_price: q.unit_price, eta: q.eta_date })) });
      }
      const reqNo = ctx.requisitions?.length ? pick(rng, ctx.requisitions) : null;
      if (x < 0.8) {
        const ref = reqNo?.req_number || `MR-${between(rng, 100000, 999999).toString(36).toUpperCase()}`;
        return r('purchase_request', 'out', ref, { pr_reference: ref, job_reference: reqNo?.job_card_number || null, vendor: pick(rng, SANDBOX_VENDORS).key,
          lines: [{ part_number: pn, description: desc, quantity: between(rng, 1, 4) }], deliver_to: 'Pioneer Car Service Center — Mussafah' });
      }
      return r('order.confirmation', 'in', `PR-${pad(between(rng, 0, 999999), 6)}`, { vendor: pick(rng, SANDBOX_VENDORS).key, vendor_order_no: `PR-${pad(between(rng, 0, 999999), 6)}`,
        status: pick(rng, ['confirmed', 'confirmed', 'eta_changed']), confirmed_eta: ymd(addDays(at, between(rng, 0, 4))), lines: [{ part_number: pn, qty: between(rng, 1, 4) }] }, { applied: true });
    }
    case 'payments': {
      const x = rng();
      const amount = inv ? money(inv.total_amount) : money(between(rng, 150, 6500));
      if (x < 0.5) return r('payment_link.created', 'out', invNo, { merchantOrderReference: invNo, amount: { currencyCode: 'AED', value: Math.round(amount * 100) }, channel: pick(rng, ['whatsapp', 'sms', 'email']) });
      if (x < 0.93) return r('payment.captured', 'in', invNo, { orderReference: crypto.randomUUID(), merchantOrderReference: invNo, amount: { currencyCode: 'AED', value: Math.round(amount * 100) },
        paymentMethod: { name: pick(rng, ['VISA', 'MASTERCARD', 'AMEX']), pan: `••••${pad(between(rng, 0, 9999), 4)}` }, state: 'CAPTURED' }, { invoice: invNo, recorded: true });
      return r('refund.requested', 'out', invNo, { merchantOrderReference: invNo, amount: { currencyCode: 'AED', value: Math.round(Math.min(amount, between(rng, 50, 600)) * 100) }, reason: 'Goodwill — part returned' });
    }
    case 'sms_email': {
      const x = rng();
      const phone = phoneFor(rng);
      if (x < 0.55) return r('sms.sent', 'out', woNo, { to: maskPhone(phone), from: 'PIONEER', template: pick(rng, ['job_received', 'estimate_ready', 'vehicle_ready', 'service_reminder', 'otp']), work_order: woNo });
      if (x < 0.82) return r('email.sent', 'out', pick(rng, [invNo, woNo]), { to: `${pick(rng, FIRST).toLowerCase()}•••@${pick(rng, ['adnoc.ae', 'gmail.com', 'outlook.com'])}`, template: pick(rng, ['invoice', 'estimate', 'survey_invite', 'technical_report']), attachments: rng() < 0.5 ? 1 : 0 });
      return r('delivery.receipt', 'in', woNo, { message_id: `SM${pad(between(rng, 0, 9999999999), 10)}`, status: rng() < 0.94 ? 'delivered' : 'undelivered', to: maskPhone(phone) }, { recorded: true });
    }
    case 'meta_whatsapp':
    case 'meta_instagram':
    case 'meta_facebook': {
      const phone = phoneFor(rng);
      if (rng() < 0.55) return r('message.received', 'in', connKey === 'meta_whatsapp' ? maskPhone(phone) : `${connKey === 'meta_instagram' ? 'IG' : 'FB'} ${between(rng, 1000, 9999)}`,
        { from: connKey === 'meta_whatsapp' ? maskPhone(phone) : `psid_${between(rng, 100000, 999999)}`, text: pick(rng, ['Is my car ready?', 'Can I book a service for tomorrow?', 'How much for 4 tyres?', 'Please send the estimate again', 'Thank you!']) }, { routed_to: 'inbox' });
      return r('message.send', 'out', woNo, { to: connKey === 'meta_whatsapp' ? maskPhone(phone) : `psid_${between(rng, 100000, 999999)}`, type: connKey === 'meta_whatsapp' ? 'template' : 'text',
        template: connKey === 'meta_whatsapp' ? pick(rng, ['estimate_ready', 'vehicle_ready', 'collection_reminder']) : undefined });
    }
    case 'website': {
      if (rng() < 0.6) return r('booking.created', 'in', plate, { name: nameFor(rng), phone: maskPhone(phoneFor(rng)), plate, make, model, service: pick(rng, ['Minor service', 'Major service', 'AC check', 'Brakes', 'Diagnosis']), slot: `${ymd(addDays(at, between(rng, 1, 5)))} ${pick(rng, ['08:00', '09:30', '11:00', '14:00', '16:30'])}` }, { appointment: `APT-${between(rng, 1000, 9999)}` });
      return r('enquiry.created', 'in', `ENQ-${between(rng, 1000, 9999)}`, { name: nameFor(rng), phone: maskPhone(phoneFor(rng)), message: pick(rng, COMPLAINTS) }, { enquiry_created: true });
    }
    default:
      return r('ping', 'out', null, {}, { ok: true });
  }
}

/** Relative daily volume of each connector in the generated / seeded traffic. */
export const TRAFFIC_WEIGHTS = { adnoc_erp: 10, adnoc_fleet: 8, tamm: 5, parts_vendor: 7, payments: 5, sms_email: 14 };

// ── Parts vendors (sandbox catalogue) ─────────────────────────────────────
/**
 * Quotes from the sandbox vendors for one part line — deterministic for a
 * part number (the same part always gets the same prices and stock today).
 */
/* Typical genuine list prices (AED) by what the part is, so a filter is not priced like a compressor. */
const PRICE_BANDS = [
  [/filter|plug|wiper|bulb|fuse|gasket|seal|clip|o-ring/i, 25, 140], [/pad|shoe|belt|hose|bearing|mount|sensor|thermostat|link|bush/i, 120, 520],
  [/disc|rotor|battery|shock|strut|pump|radiator|alternator|starter|injector|coil|tyre|tire|caliper/i, 320, 1600],
  [/compressor|gearbox|transmission|turbo|ecu|engine|airbag|headlamp|headlight/i, 1400, 6800],
];
function listPrice(key, description) {
  const band = PRICE_BANDS.find(([re]) => re.test(String(description || '')));
  const [lo, hi] = band ? [band[1], band[2]] : [60, 900];
  return lo + (hashInt(key) % (hi - lo));
}

export function vendorQuotes({ part_number, description, quantity = 1 }, at = new Date()) {
  const key = String(part_number || description || 'part').trim().toUpperCase();
  const base = listPrice(key, description);             // AED, list price of the genuine part
  const qty = Math.max(1, Math.min(999, Number(quantity) || 1));
  return SANDBOX_VENDORS.map((v, i) => {
    const h = hashInt(`${key}|${v.key}|${ymd(at)}`);
    const stock = (h % 34) - 6;                          // ≤ 0 → out of stock
    const inStock = stock >= qty;
    const unit = money(base * v.factor * (0.96 + (h % 9) / 100));
    const days = inStock ? (v.sameDay ? 0 : 1) : 3 + (h % 6);
    return {
      vendor_key: v.key, vendor: v.name, type: v.type, location: v.location,
      in_stock: inStock, stock: Math.max(0, stock), unit_price: unit, currency: 'AED',
      total: money(unit * qty), vat: money(unit * qty * 0.05), lead_time_days: days,
      eta_date: ymd(addDays(at, days)), eta_label: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days`,
      rank: i,
    };
  });
}

// ── TAMM (sandbox registry) ───────────────────────────────────────────────
const ALT_MODELS = {
  toyota: ['Land Cruiser', 'Prado', 'Hilux', 'Camry', 'Corolla', 'Fortuner'], nissan: ['Patrol', 'Sunny', 'Altima', 'X-Trail', 'Navara'],
  mitsubishi: ['Pajero', 'L200', 'Attrage'], ford: ['Ranger', 'Explorer', 'F-150'], lexus: ['LX 600', 'GX 460', 'ES 350'], hyundai: ['Elantra', 'Tucson', 'H-1'],
};
const OTHER_OWNERS = ['Al Waha Logistics LLC', 'Rashid Saeed Al Ketbi', 'Gulf Fleet Leasing PJSC', 'Huda Salem Al Nuaimi', 'Najm Car Rental LLC'];
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').replace(/\b(llc|pjsc|l l c|co|company|est|the)\b/g, '').replace(/\s+/g, ' ').trim();

/**
 * The sandbox TAMM record for a vehicle — derived from its plate and VIN, so
 * the same vehicle always gets the same answer. About one plate in ten comes
 * back registered to someone else, one in twenty with a different model, a few
 * with an expired registration or a mortgage, so the checks have something to
 * show. `account`: { full_name, company_name, entity_name, type }.
 */
export function tammRecord(vehicle, account = {}, at = new Date()) {
  const plate = [vehicle.plate_code, vehicle.plate_number].filter(Boolean).join(' ').trim();
  const vin = String(vehicle.vin || '').trim().toUpperCase();
  const h = hashInt(`${plate.toUpperCase()}|${vin}`);
  const company = account.entity_name || account.company_name || null;
  const isCompany = !!company || ['fleet', 'corporate', 'business', 'insurance'].includes(account.type);
  const accountName = company || account.full_name || '';
  const ownerMismatch = h % 10 === 3;
  const modelMismatch = (h >>> 3) % 20 === 5;
  const registeredOwner = ownerMismatch ? OTHER_OWNERS[h % OTHER_OWNERS.length] : (accountName || OTHER_OWNERS[h % OTHER_OWNERS.length]);
  const ownerIsCompany = ownerMismatch ? /llc|pjsc|logistics|leasing|rental/i.test(registeredOwner) : isCompany;
  const expiry = addDays(at, ((h >>> 4) % 520) - 20);
  const expired = ymd(expiry) < ymd(at);
  const mortgaged = (h >>> 9) % 9 === 2;
  const alts = ALT_MODELS[String(vehicle.make || '').toLowerCase()] || [];
  const tammModel = modelMismatch ? (alts.find(m => norm(m) !== norm(vehicle.model)) || 'Other model') : vehicle.model;
  const tammYear = vehicle.year || 2016 + (h % 9);
  const chassis = vin || `JTM${(h % 0xFFFFFFF).toString(16).toUpperCase().padStart(8, '0')}${pad(h % 1000000, 6)}`;
  const names = [account.entity_name, account.company_name, account.full_name].filter(Boolean).map(norm);
  const ownerMatch = names.length > 0 && names.some(n => n && (n === norm(registeredOwner) || norm(registeredOwner).includes(n) || n.includes(norm(registeredOwner))));
  const makeModelMatch = norm(vehicle.make) !== '' && !modelMismatch;
  const checks = [
    { key: 'owner', label: 'Registered owner matches the account', ok: ownerMatch, detail: ownerMatch ? registeredOwner : `TAMM: ${registeredOwner} · On file: ${accountName || '—'}` },
    { key: 'make_model', label: 'Make / model match', ok: makeModelMatch, detail: `TAMM: ${vehicle.make || '—'} ${tammModel || '—'} · On file: ${vehicle.make || '—'} ${vehicle.model || '—'}` },
    { key: 'registration', label: 'Registration valid', ok: !expired, detail: `${expired ? 'Expired' : 'Valid until'} ${ymd(expiry)}` },
    { key: 'mortgage', label: 'No mortgage / lien', ok: !mortgaged, warn: true, detail: mortgaged ? 'Mortgaged — Gulf Commercial Bank (sandbox)' : 'None recorded' },
    { key: 'vin', label: 'Chassis number on file', ok: !!vin, warn: true, detail: vin ? 'Matches the registry' : `Registry chassis ${chassis} — add it to the vehicle` },
  ];
  const blocking = checks.filter(c => !c.ok && !c.warn).length;
  return {
    status: blocking ? 'attention' : checks.some(c => !c.ok) ? 'verified_with_notes' : 'verified',
    registry: {
      plate: plate || null, emirate: vehicle.plate_emirate || ['Abu Dhabi', 'Dubai', 'Sharjah'][h % 3],
      traffic_file_no: String(10000000 + (h % 89999999)),
      registered_owner: registeredOwner,
      owner_type: ownerIsCompany ? 'company' : 'individual',
      owner_id: ownerIsCompany ? `Trade licence CN-${pad(h % 10000000, 7).slice(0, 3)}••••` : `Emirates ID 784-••••-•••${pad(h % 10000, 4).slice(-4)}-•`,
      make: vehicle.make || null, model: tammModel || null, year: tammYear, chassis_no: chassis,
      registration_expiry: ymd(expiry), registration_status: expired ? 'expired' : 'valid',
      insurance_expiry: ymd(addDays(at, ((h >>> 6) % 400) - 15)),
      mortgage: mortgaged ? 'Gulf Commercial Bank (sandbox)' : null,
    },
    checks,
  };
}

// ── Real references for the sample traffic ─────────────────────────────────
/** Rows from a query helper that returns either rows or [rows, fields]. */
export const rowsOf = r => (Array.isArray(r) && Array.isArray(r[0]) ? r[0] : Array.isArray(r) ? r : []);

/**
 * The workshop's own invoice / work order / requisition numbers and plates, so
 * generated traffic points at records that exist. `q(sql, params)` is any
 * query helper (lib/database.js query, or the demo seeder's). Read-only.
 */
export async function loadTrafficContext(q, workshopId) {
  const get = async (sql) => { try { return rowsOf(await q(sql, [workshopId])); } catch { return []; } };
  const [invoices, workOrders, plates, requisitions, fleet] = await Promise.all([
    get(`SELECT i.invoice_number, i.total_amount, i.tax_amount, i.currency, c.code AS customer_code
           FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
          WHERE i.workshop_id = ? AND i.invoice_number NOT LIKE 'CN-%' ORDER BY i.id DESC LIMIT 150`),
    get(`SELECT wo.work_order_number, TRIM(CONCAT_WS(' ', v.plate_code, v.plate_number)) AS plate
           FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
          WHERE wo.workshop_id = ? AND wo.work_order_number IS NOT NULL ORDER BY wo.id DESC LIMIT 150`),
    get(`SELECT TRIM(CONCAT_WS(' ', plate_code, plate_number)) AS plate FROM vehicles
          WHERE workshop_id = ? AND plate_number IS NOT NULL AND plate_number <> '' ORDER BY id DESC LIMIT 200`),
    get(`SELECT r.req_number, jc.job_card_number FROM material_requisitions r LEFT JOIN job_cards jc ON jc.id = r.job_card_id
          WHERE r.workshop_id = ? ORDER BY r.id DESC LIMIT 80`),
    get(`SELECT fleet_code FROM vehicles WHERE workshop_id = ? AND fleet_code IS NOT NULL AND fleet_code <> '' ORDER BY id DESC LIMIT 100`),
  ]);
  return {
    invoices, workOrders: workOrders.map(w => ({ ...w, plate: w.plate || null })),
    plates: plates.map(p => p.plate).filter(Boolean), requisitions, fleetCodes: fleet.map(f => f.fleet_code),
  };
}
