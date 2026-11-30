// The demo workshop's master data: the workshop row, roles (copied from
// workshop 1), staff users, technicians and teams, bays, customers and their
// cars, stock, price list and settings. Plain SQL — none of it is a workflow
// step. Returns a context object the history and live builders use.
import {
  DEMO_SLUG, DEMO_NAME, insertOne, insertMany, bcrypt, sqlDT, sqlD, addDays, makeRng,
} from './demo-common.mjs';
import {
  STAFF, TECHNICIANS, BAYS, ENTITIES, INTERNAL_ACCOUNTS, STAFF_CUSTOMERS, WALKINS, CORPORATE, INSURERS,
  PORTAL_CUSTOMER, makeVin, makePlate, COLOURS, PARTS,
} from './demo-data.mjs';

const SOURCE_WORKSHOP = 1;

/** The demo workshop's id: found by slug, created when missing (copying workshop 1's branding). */
export async function ensureWorkshop(q) {
  const [src] = await q('SELECT * FROM workshops WHERE id = ?', [SOURCE_WORKSHOP]);
  const [have] = await q('SELECT id FROM workshops WHERE slug = ?', [DEMO_SLUG]);
  const row = {
    name: DEMO_NAME, slug: DEMO_SLUG, type: src?.type || 'other', plan_id: src?.plan_id ?? null, status: 'active',
    logo_url: src?.logo_url || null, logo_url_white: src?.logo_url_white || null,
    phone: src?.phone || '+97141234567', email: 'demo@pioneer-demo.example.com',
    address: src?.address || 'Al Quoz Industrial Area 3', building_name: src?.building_name || null, floor: src?.floor || null,
    office_number: src?.office_number || null, area: src?.area || 'Al Quoz', city: src?.city || 'Dubai', emirate: src?.emirate || 'Dubai',
    country: 'UAE', currency: 'AED', timezone: 'Asia/Dubai', trial_ends_at: sqlDT(addDays(new Date(), 365)),
    subdomain: DEMO_SLUG, settings: JSON.stringify({ demo: true }), industry: src?.industry || null,
    company_lat: src?.company_lat ?? null, company_lng: src?.company_lng ?? null,
  };
  if (have) {
    const cols = Object.keys(row);
    await q(`UPDATE workshops SET ${cols.map(c => `\`${c}\` = ?`).join(', ')} WHERE id = ?`, [...cols.map(c => row[c]), have.id]);
    return have.id;
  }
  return insertOne(q, 'workshops', { ...row, created_at: sqlDT(addDays(new Date(), -400)) });
}

export async function buildMaster(q, W, { password, now = new Date() }) {
  const rng = makeRng(77);
  const ctx = { W, users: {}, roles: {}, mechanics: [], bays: [], customers: [], vehicles: [], entities: {}, counts: {} };
  const hash = await bcrypt.hash(password, 10);

  // ── Roles: workshop 1's, same slugs / modules / capabilities ──
  const roles = await q('SELECT name, name_ar, slug, description, modules, capabilities, is_system, is_active FROM roles WHERE workshop_id = ? ORDER BY id', [SOURCE_WORKSHOP]);
  for (const r of roles) {
    ctx.roles[r.slug] = await insertOne(q, 'roles', {
      workshop_id: W, name: r.name, name_ar: r.name_ar, slug: r.slug, description: r.description,
      modules: r.modules == null ? null : (typeof r.modules === 'string' ? r.modules : JSON.stringify(r.modules)),
      capabilities: r.capabilities == null ? null : (typeof r.capabilities === 'string' ? r.capabilities : JSON.stringify(r.capabilities)),
      is_system: r.is_system, is_active: r.is_active,
    });
  }
  ctx.counts.roles = roles.length;

  // ── Staff users ──
  let phone = 4001;
  for (const s of STAFF) {
    const id = await insertOne(q, 'users', {
      workshop_id: W, full_name: s.full_name, username: s.username, email: `${s.username}@example.com`, phone: `+97150000${phone++}`,
      password: hash, role: s.role, role_id: s.slug ? ctx.roles[s.slug] || null : null, is_active: 1, is_owner: 0,
      email_verified: 1, created_at: sqlDT(addDays(now, -380)),
    });
    ctx.users[s.key] = { id, ...s };
  }
  ctx.counts.users = STAFF.length;

  // ── Bays ──
  for (const b of BAYS) {
    ctx.bays.push({ ...b, id: await insertOne(q, 'service_bays', { workshop_id: W, ...b, capacity: 1, is_active: 1, created_at: sqlDT(addDays(now, -400)) }) });
  }

  // ── Technicians, two teams ──
  const badges = new Set((await q("SELECT badge_code FROM mechanics WHERE badge_code IS NOT NULL")).map(r => r.badge_code));
  let mPhone = 3001;
  for (const t of TECHNICIANS) {
    let badge; do { badge = '42' + rng.digits(8); } while (badges.has(badge)); badges.add(badge);
    const userId = t.login ? ctx.users[t.login].id : null;
    const id = await insertOne(q, 'mechanics', {
      workshop_id: W, user_id: userId, full_name: t.name, phone: `+97150000${mPhone++}`,
      email: `${t.name.toLowerCase().replace(/[^a-z]+/g, '.')}@pioneer-demo.example.com`,
      specialty: t.specialty, status: 'available', is_active: 1, rating: t.rating, total_jobs_completed: 0,
      service_bay_id: ctx.bays[t.bay - 1].id, team_leader_id: ctx.users[t.team].id, joined_at: t.joined,
      skills: JSON.stringify(t.skills), badge_code: badge, created_at: sqlDT(new Date(t.joined + 'T09:00:00')),
      license_number: `DXB-TECH-${rng.digits(5)}`,
    });
    ctx.mechanics.push({ id, ...t, teamLeaderId: ctx.users[t.team].id });
  }

  // ── Group entities ──
  for (const name of ENTITIES) {
    ctx.entities[name] = await insertOne(q, 'customer_entities', { workshop_id: W, name, is_active: 1, created_by: ctx.users.manager.id });
  }

  // ── Customers and their cars ──
  let cPhone = 2101;
  const since = () => sqlDT(addDays(now, -rng.int(120, 900)));
  const addCustomer = async c => {
    c.phone = `+97150000${cPhone++}`;
    c.created_at = c.created_at || since();
    const id = await insertOne(q, 'customers', {
      workshop_id: W, full_name: c.full_name, company_name: c.company_name || null, email: c.email || null, phone: c.phone,
      type: c.type, customer_class: c.cls, customer_subcategory: c.sub, entity_id: c.entity_id || null, code: c.code || null,
      client_category: c.client_category || 'other', emirate: c.emirate || 'Dubai', city: c.emirate === 'Abu Dhabi' ? 'Abu Dhabi' : c.emirate || 'Dubai',
      area: c.area || null, credit_limit: c.credit || 0, is_active: 1, notes: c.notes || null,
      marketing_consent: c.consent ? 1 : 0, marketing_consent_at: c.consent ? since() : null, marketing_consent_source: c.consent ? 'intake_form' : null,
      preferred_channel: c.channel || 'whatsapp', created_at: c.created_at,
    });
    const cust = { id, ...c, vehicles: [] };
    ctx.customers.push(cust);
    return cust;
  };
  const addVehicle = async (cust, [make, model, year, vtype], profile, extra = {}) => {
    const emirate = extra.emirate || (cust.cls === 'internal' && cust.emirate) || rng.weighted([['Dubai', 7], ['Abu Dhabi', 1.5], ['Sharjah', 1.5], ['Ajman', 0.4], ['Ras Al Khaimah', 0.3]]);
    const plate = makePlate(rng, emirate);
    const age = Math.max(0.3, (now.getFullYear() + now.getMonth() / 12) - year - 0.3);
    const daily = { taxi: 260, fleet4x4: 130, bus: 160, leasing: 70, private: 48, insurance: 45, corporate: 90 }[profile] || 50;
    const odoNow = Math.round((age * 365 * daily * (0.85 + rng.next() * 0.3)) / 10) * 10 + 800;
    const v = {
      workshop_id: W, customer_id: cust.id, make, model, vehicle_type: vtype, year, ...plate,
      vin: makeVin(rng, make, year), color: rng.pick(COLOURS), mileage: odoNow,
      fuel_type: /Hybrid/.test(model) ? 'hybrid' : ['medium_truck', 'medium_bus', 'large_bus', 'large_truck'].includes(vtype) && !/Hiace|Urvan/.test(model) ? 'diesel' : 'petrol',
      transmission: ['Canter', 'Coaster', 'Rosa'].includes(model) ? 'manual' : 'automatic',
      fleet_code: extra.fleet_code || null, is_active: 1, created_at: cust.created_at,
      engine_no: cust.cls === 'internal' ? `${make.slice(0, 2).toUpperCase()}${rng.digits(7)}` : null,
    };
    const id = await insertOne(q, 'vehicles', v);
    const veh = { id, ...v, profile, odoNow, daily, customer: cust };
    cust.vehicles.push(veh); ctx.vehicles.push(veh);
    return veh;
  };

  // Internal accounts (fleet / asset / insurance) and staff
  for (const a of INTERNAL_ACCOUNTS) {
    const cust = await addCustomer({
      full_name: a.name, company_name: a.company, email: a.email, type: a.type, cls: 'internal', sub: a.sub,
      entity_id: ctx.entities[ENTITIES[a.entity]], code: a.code, emirate: a.emirate, credit: a.credit, channel: 'email',
      notes: `Account contact: ${a.contact}. Billed on account (monthly statement).`, client_category: a.sub === 'fleet' ? 'fleet' : 'other',
      created_at: sqlDT(addDays(now, -rng.int(500, 900))),
    });
    let n = 1;
    for (const [make, model, year, vtype, count] of a.fleet) {
      for (let i = 0; i < count; i++) {
        const profile = /Camry|Innova/.test(model) ? 'taxi' : ['Rosa', 'Coaster'].includes(model) ? 'bus'
          : a.sub === 'fleet' && /Land Cruiser|Hilux|Patrol/.test(model) ? 'fleet4x4' : a.sub === 'insurance' ? 'insurance' : 'leasing';
        await addVehicle(cust, [make, model, year, vtype], profile, { emirate: a.emirate, fleet_code: `${a.code.split('-')[0]}-${String(n++).padStart(3, '0')}` });
      }
    }
  }
  cPhone = 2301;
  for (const s of STAFF_CUSTOMERS) {
    const cust = await addCustomer({ full_name: s.name, email: s.email, type: 'individual', cls: 'internal', sub: 'staff',
      entity_id: ctx.entities['Pioneer Car Service Center'], emirate: 'Dubai', channel: 'whatsapp', notes: 'Group employee — staff rate.' });
    await addVehicle(cust, s.car, 'private');
  }
  // External: walk-ins, corporate fleets, insurers
  cPhone = 2401;
  for (const [name, mail, emirate, cars] of WALKINS) {
    const cust = await addCustomer({ full_name: name, email: mail ? `${mail}@example.com` : null, type: 'individual', cls: 'external', sub: 'walkin',
      emirate, consent: rng.chance(0.7), channel: rng.weighted([['whatsapp', 6], ['sms', 2], ['call', 1], ['email', 1]]) });
    for (const car of cars) await addVehicle(cust, car, 'private', { emirate: rng.chance(0.8) ? emirate : undefined });
  }
  for (const c of CORPORATE) {
    const cust = await addCustomer({ full_name: c.name, company_name: c.name, email: c.email, type: 'business', cls: 'external', sub: 'fleet', code: c.code,
      emirate: c.emirate, credit: c.credit, channel: 'email', notes: `Contact: ${c.contact}. 30-day credit terms.`, client_category: 'corporate' });
    for (const car of c.fleet) await addVehicle(cust, car, 'corporate', { emirate: c.emirate });
  }
  for (const c of INSURERS) {
    const cust = await addCustomer({ full_name: c.name, company_name: c.name, email: c.email, type: 'insurance', cls: 'external', sub: 'insurance', code: c.code,
      emirate: 'Dubai', credit: 60000, channel: 'email', notes: `Contact: ${c.contact}. Approved garage — claims paid on the insurer's LPO.` });
    for (const car of c.fleet) await addVehicle(cust, car, 'insurance', { emirate: 'Dubai' });
  }
  ctx.counts.customers = ctx.customers.length;
  ctx.counts.vehicles = ctx.vehicles.length;

  // ── Customer portal login for one walk-in (same demo password) ──
  const portal = ctx.customers.find(c => c.full_name === PORTAL_CUSTOMER);
  if (portal) {
    const uid = await insertOne(q, 'users', {
      workshop_id: W, full_name: portal.full_name, username: 'demo.customer', email: portal.email, password: hash, role: 'customer',
      is_active: 1, is_owner: 0, email_verified: 1,
    });
    await q('UPDATE customers SET user_id = ?, password_hash = ?, is_verified = 1, portal_invited_at = ?, portal_invited_by = ? WHERE id = ?',
      [uid, hash, sqlDT(addDays(now, -40)), ctx.users.advisor.id, portal.id]);
    ctx.portal = { customerId: portal.id, userId: uid, email: portal.email };
  }

  // ── Stock: a Genuine and an After-Market SKU per part ──
  const locations = [['Main Store — Al Quoz', 'main_store'], ['Workshop Floor Trolley', 'workshop_sub'], ['Tyre Bay Rack', 'workshop_sub'], ['Body Shop Consumables', 'workshop_sub']];
  const loc = {};
  for (const [name, type] of locations) loc[name] = await insertOne(q, 'inventory_locations', { workshop_id: W, name, location_type: type, is_active: 1 });
  const stock = [];
  const QTY = { oil: [36, 60], oil_filter: [24, 40], air_filter: [10, 18], cabin_filter: [12, 20], fuel_filter: [6, 10], plugs: [5, 8], pads_front: [6, 10], discs_front: [1, 4],
    pads_rear: [5, 8], refrigerant: [14, 20], compressor: [0, 1], pag_oil: [8, 12], battery: [6, 2], tyre: [16, 24], shock: [4, 6], atf: [48, 72], timing_kit: [2, 3],
    water_pump: [2, 3], coolant: [18, 24], radiator: [1, 2], alternator: [1, 1], gasket: [3, 5], wipers: [10, 20] };
  for (const [key, [desc, gpn, apn, gp, ap]] of Object.entries(PARTS)) {
    if (!QTY[key]) continue; // body parts are ordered per job
    const where = key === 'tyre' ? loc['Tyre Bay Rack'] : loc['Main Store — Al Quoz'];
    const [gq, aq] = QTY[key];
    const reorder = Math.max(1, Math.round(Math.max(gq, aq) / 4));
    stock.push({ workshop_id: W, location_id: where, part_number: gpn, description: `${desc} — Genuine`, quantity_on_hand: gq, quantity_reserved: key === 'pads_front' ? 2 : 0,
      avg_cost: Math.round(gp * 0.64 * 100) / 100, last_purchase_cost: Math.round(gp * 0.66), reorder_level: reorder });
    stock.push({ workshop_id: W, location_id: where, part_number: apn, description: `${desc} — After-Market`, quantity_on_hand: aq, quantity_reserved: 0,
      avg_cost: Math.round(ap * 0.55 * 100) / 100, last_purchase_cost: Math.round(ap * 0.57), reorder_level: reorder });
  }
  for (const key of ['oil', 'oil_filter', 'coolant', 'wipers']) {
    const [desc, gpn, , gp] = PARTS[key];
    stock.push({ workshop_id: W, location_id: loc['Workshop Floor Trolley'], part_number: gpn, description: `${desc} — Genuine (floor stock)`, quantity_on_hand: rng.int(3, 8),
      quantity_reserved: 0, avg_cost: Math.round(gp * 0.64 * 100) / 100, last_purchase_cost: Math.round(gp * 0.66), reorder_level: 2 });
  }
  for (const [pn, desc, qty, cost] of [['PNT-BASE-WHT', 'Base coat — white (1 L)', 14, 145], ['PNT-CLR-2K', 'Clear coat 2K (1 L)', 9, 120], ['PNT-PRM-GRY', 'Primer filler — grey (1 L)', 3, 85], ['CNS-MASK-48', 'Masking tape 48 mm (roll)', 40, 9]]) {
    stock.push({ workshop_id: W, location_id: loc['Body Shop Consumables'], part_number: pn, description: desc, quantity_on_hand: qty, quantity_reserved: 0, avg_cost: cost, last_purchase_cost: cost, reorder_level: 4 });
  }
  await insertMany(q, 'inventory_stock', stock);
  ctx.counts.stock_rows = stock.length;
  ctx.locations = loc;

  const warranty = [['pads_front', 'Gulf Brake Parts Trading', 6, 10000], ['battery', 'Emirates Battery Supplies', 18, null], ['compressor', 'Cool Air Auto Spares', 12, 20000],
    ['alternator', 'Al Quoz Auto Electricals', 12, 20000], ['shock', 'Desert Suspension LLC', 12, 20000], ['tyre', 'Tyre Hub Distribution', 24, 40000],
    ['radiator', 'Cool Air Auto Spares', 12, 20000], ['timing_kit', 'Gulf Engine Components', 12, 40000]];
  await insertMany(q, 'supplier_warranty_terms', warranty.flatMap(([key, supplier, months, km]) => [
    { workshop_id: W, part_number: PARTS[key][1], part_name: `${PARTS[key][0]} — Genuine`, supplier_name: 'Authorised dealer parts', warranty_months: Math.max(months, 12), warranty_km: km, warranty_conditions: 'Fitted by the workshop; invoice required.', is_active: 1 },
    { workshop_id: W, part_number: PARTS[key][2], part_name: `${PARTS[key][0]} — After-Market`, supplier_name: supplier, warranty_months: months, warranty_km: km, warranty_conditions: 'Supplier warranty; fitted by the workshop.', is_active: 1 },
  ]));

  // ── Price list ──
  const pricing = [
    ['Standard labour rate — per hour', 'all', 180, 150, 400, 50, 'Default workshop labour rate. VAT 5% on top.'],
    ['Minor service (oil & filter)', 'all', 349, 299, 520, 40, 'Published rate incl. labour, oil and filter. VAT 5% on top.'],
    ['Major service (40,000 km)', 'all', 1180, 950, 1800, 0, 'Published rate. VAT 5% on top.'],
    ['Front brake service — per axle', 'all', 420, 300, 1600, 0, 'Labour + pads; discs extra.'],
    ['AC service and regas', 'all', 289, 220, 600, 0, 'Includes refrigerant up to 800 g.'],
    ['Computer diagnostic — fixed fee', 'all', 150, 150, 150, 0, 'Deducted from the repair if approved.'],
    ['Wheel alignment — four wheel', 'all', 129, 99, 250, 0, 'Published rate.'],
    ['Fleet contract labour — per hour', 'fleet', 145, 120, 200, 0, 'Group fleet contract rate (internal accounts).'],
    ['Corporate account labour — per hour', 'business', 160, 140, 220, 0, '30-day credit accounts.'],
    ['Recovery and towing — within Dubai', 'all', 250, 180, 500, 40, 'Recovery truck, within Dubai.'],
    ['Technical inspection report', 'all', 150, 150, 150, 0, 'Fixed cost of the supplementary estimate (Settings).'],
  ];
  await insertMany(q, 'service_pricing_rules', pricing.map(([name, ct, base, min, max, exp, desc], i) => ({
    workshop_id: W, name, service_bay_id: null, customer_type: ct, base_price: base, travel_fee_per_km: 0, min_price: min, max_price: max,
    cash_fee_pct: 0, express_surcharge: exp, priority: i, description: desc, is_active: 1 })));

  // ── Settings and configuration copied from workshop 1 ──
  const copy = async (table, cols, where = '') => {
    const rows = await q(`SELECT ${cols.map(c => `\`${c}\``).join(', ')} FROM \`${table}\` WHERE workshop_id = ? ${where}`, [SOURCE_WORKSHOP]);
    await insertMany(q, table, rows.map(r => ({ workshop_id: W, ...Object.fromEntries(cols.map(c => [c, typeof r[c] === 'object' && r[c] !== null ? JSON.stringify(r[c]) : r[c]])) })));
    return rows.length;
  };
  await copy('work_order_categories', ['name', 'name_ar', 'slug', 'color', 'icon', 'description', 'is_active', 'sort_order']);
  await copy('notification_templates', ['template_key', 'label', 'channels', 'message', 'is_active']);
  await copy('settings', ['key', 'value', 'type'], "AND `key` IN ('survey_auto_issue', 'label_template')");
  const settings = [
    ['vat_enabled', 'true', 'boolean'], ['vat_rate', '5', 'number'], ['vat_number', '100398765400003', 'string'],
    ['supplementary_fixed_cost', '150', 'number'], ['supplementary_fixed_cost_label', 'Technical inspection report', 'string'],
    ['scan_station_badge_required', 'false', 'boolean'],
  ];
  for (const [key, value, type] of settings) {
    await q('INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `type` = VALUES(`type`)', [W, key, value, type]);
  }
  await insertOne(q, 'report_schedules', { workshop_id: W, frequency: 'daily', cron_expression: '0 7 * * *', recipients: JSON.stringify(['demo.manager@example.com', 'demo.gm@example.com']), is_active: 1 });

  return ctx;
}

/** Fleet coordinator links (Fleet Intake): one per fleet account. */
export async function addFleetLinks(q, ctx, rng) {
  const out = [];
  for (const c of ctx.customers.filter(x => x.cls === 'internal' && x.sub === 'fleet')) {
    const token = rng.hex(48);
    const id = await insertOne(q, 'fleet_intake_links', { workshop_id: ctx.W, customer_id: c.id, token, label: `${c.full_name} — fleet coordinator`,
      contact_name: 'Fleet coordinator', contact_phone: null, is_active: 1, created_by: ctx.users.manager.id, submission_count: 0 });
    out.push({ id, customer: c, token });
  }
  return out;
}

export { sqlD };
