// Invented demo data: people, companies, cars, parts and the workshop's menu of jobs.
// Nothing here is a real customer. Phones are in the fake range +971 50 000 xxxx,
// e-mails are @example.com, VINs are generated (17 characters, never I/O/Q).

// ── Staff (users) ─────────────────────────────────────────────────────────
// role: users.role enum; slug: the roles row (copied from workshop 1).
export const STAFF = [
  { key: 'gm',         username: 'demo.gm',         full_name: 'Faisal Al Hammadi', role: 'general_manager',  slug: 'general_manager',  title: 'General Manager' },
  { key: 'manager',    username: 'demo.manager',    full_name: 'Karim Mansour',     role: 'workshop_manager', slug: 'workshop_manager', title: 'Workshop Manager' },
  { key: 'advisor',    username: 'demo.advisor',    full_name: 'Lina Haddad',       role: 'service_advisor',  slug: 'service_advisor',  title: 'Service Advisor' },
  { key: 'advisor2',   username: 'demo.advisor2',   full_name: 'Sameer Joshi',      role: 'service_advisor',  slug: 'service_advisor',  title: 'Service Advisor' },
  { key: 'supervisor', username: 'demo.supervisor', full_name: 'Omar Farouk',       role: 'supervisor',       slug: 'supervisor',       title: 'Supervisor' },
  { key: 'foreman',    username: 'demo.foreman',    full_name: 'Babu Krishnan',     role: 'workshop_foreman', slug: 'workshop_foreman', title: 'Workshop Foreman' },
  { key: 'store',      username: 'demo.store',      full_name: 'Anwar Hussain',     role: 'part_advisor',     slug: 'storekeeper',      title: 'Storekeeper' },
  { key: 'leader1',    username: 'demo.leader1',    full_name: 'Rashid Qureshi',    role: 'dispatcher',       slug: 'team_leader',      title: 'Team Leader — Team A (mechanical & electrical)' },
  { key: 'leader2',    username: 'demo.leader2',    full_name: 'George Varghese',   role: 'dispatcher',       slug: 'team_leader',      title: 'Team Leader — Team B (body, AC & tyres)' },
  { key: 'qa',         username: 'demo.qa',         full_name: 'Yousef Al Amiri',   role: 'dispatcher',       slug: 'quality_analyst',  title: 'Quality Analyst' },
  { key: 'security',   username: 'demo.security',   full_name: 'Abdullah Saeed',    role: 'dispatcher',       slug: 'security_guard',   title: 'Security Guard — gate passes' },
  { key: 'tech1',     username: 'demo.tech1',      full_name: 'Ramesh Kumar',      role: 'mechanic',         slug: null,               title: 'Technician (Team A) — technician app' },
  { key: 'tech2',      username: 'demo.tech2',      full_name: 'Mohammed Rafiq',    role: 'mechanic',         slug: null,               title: 'Technician (Team B) — technician app' },
];

// ── Technicians (mechanics) — two teams, skills = lib/intake-rules.js JOB_TYPES keys ──
export const TECHNICIANS = [
  { name: 'Ramesh Kumar',    team: 'leader1', specialty: 'engine',       skills: ['service', 'repair', 'diagnostic'],          login: 'tech1', bay: 2, rating: 4.8, joined: '2019-03-10' },
  { name: 'Imran Shaikh',    team: 'leader1', specialty: 'transmission', skills: ['service', 'repair'],                        bay: 3, rating: 4.6, joined: '2020-08-01' },
  { name: 'Joseph Mathew',   team: 'leader1', specialty: 'electrical',   skills: ['diagnostic', 'repair', 'other'],            bay: 4, rating: 4.7, joined: '2018-11-15' },
  { name: 'Bilal Ahmed',     team: 'leader1', specialty: 'general',      skills: ['service', 'repair', 'other'],               bay: 1, rating: 4.5, joined: '2021-05-20' },
  { name: 'Suresh Nair',     team: 'leader1', specialty: 'diagnostics',  skills: ['diagnostic', 'service', 'repair', 'other'], bay: 4, rating: 4.9, joined: '2017-02-01' },
  { name: 'Arjun Pillai',    team: 'leader1', specialty: 'general',      skills: ['service', 'repair'],                        bay: 1, rating: 4.4, joined: '2022-09-12' },
  { name: 'Mohammed Rafiq',  team: 'leader2', specialty: 'bodywork',     skills: ['bodywork', 'accident', 'repair'],           login: 'tech2', bay: 6, rating: 4.8, joined: '2018-06-03' },
  { name: 'Anil Thomas',     team: 'leader2', specialty: 'bodywork',     skills: ['bodywork', 'accident'],                     bay: 7, rating: 4.6, joined: '2020-01-19' },
  { name: 'Nasir Khan',      team: 'leader2', specialty: 'tires',        skills: ['service', 'repair', 'other'],               bay: 8, rating: 4.5, joined: '2021-10-04' },
  { name: 'Faisal Rahman',   team: 'leader2', specialty: 'electrical',   skills: ['diagnostic', 'repair', 'other', 'service'], bay: 5, rating: 4.7, joined: '2019-07-22' },
  { name: 'Hassan Darwish',  team: 'leader2', specialty: 'engine',       skills: ['repair', 'service', 'diagnostic'],          bay: 2, rating: 4.6, joined: '2020-04-11' },
  { name: 'Ravi Shankar',    team: 'leader2', specialty: 'tires',        skills: ['service', 'other', 'repair', 'accident'],   bay: 8, rating: 4.3, joined: '2023-02-27' },
];

export const BAYS = [
  { name: 'Bay 1 — Quick Service',      bay_number: '1', bay_type: 'quick_service', color: '#0EA5E9' },
  { name: 'Bay 2 — General Repair',     bay_number: '2', bay_type: 'general',       color: '#3B82F6' },
  { name: 'Bay 3 — General Repair',     bay_number: '3', bay_type: 'general',       color: '#3B82F6' },
  { name: 'Bay 4 — Diagnostics',        bay_number: '4', bay_type: 'diagnostic',    color: '#8B5CF6' },
  { name: 'Bay 5 — Electrical & AC',    bay_number: '5', bay_type: 'general',       color: '#14B8A6' },
  { name: 'Bay 6 — Body Shop',          bay_number: '6', bay_type: 'bodywork',      color: '#F97316' },
  { name: 'Bay 7 — Paint Booth',        bay_number: '7', bay_type: 'bodywork',      color: '#EF4444' },
  { name: 'Bay 8 — Tyres & Alignment',  bay_number: '8', bay_type: 'alignment',     color: '#22C55E' },
];

// ── Group entities and internal accounts ─────────────────────────────────
export const ENTITIES = ['ADNOC Group Companies (Demo)', 'Al Noor Transport Group', 'Gulf Crest Leasing', 'Pioneer Car Service Center'];

// fleet: [make, model, year, vehicle_type, count]
export const INTERNAL_ACCOUNTS = [
  { name: 'ADNOC Fleet Services (Demo)', company: 'ADNOC Fleet Services (Demo)', sub: 'fleet', entity: 0, code: 'FLT-001', type: 'fleet', emirate: 'Abu Dhabi', email: 'fleet.desk@adnoc-demo.example.com',
    contact: 'Fleet desk', credit: 250000, fleet: [['Toyota', 'Land Cruiser', 2023, 'suv', 6], ['Toyota', 'Hilux', 2022, 'medium_truck', 5], ['Nissan', 'Patrol', 2024, 'suv', 3], ['Toyota', 'Coaster', 2021, 'medium_bus', 1]] },
  { name: 'Al Noor Taxi', company: 'Al Noor Taxi LLC', sub: 'fleet', entity: 1, code: 'FLT-002', type: 'fleet', emirate: 'Dubai', email: 'maintenance@alnoortaxi.example.com',
    contact: 'Maintenance coordinator', credit: 120000, fleet: [['Toyota', 'Hybrid Camry', 2023, 'sedan', 8], ['Toyota', 'Innova Hybrid', 2024, 'crossover', 4]] },
  { name: 'Al Noor School Transport', company: 'Al Noor School Transport LLC', sub: 'fleet', entity: 1, code: 'FLT-003', type: 'fleet', emirate: 'Sharjah', email: 'transport@alnoorschools.example.com',
    contact: 'Transport officer', credit: 60000, fleet: [['Mitsubishi', 'Rosa', 2020, 'medium_bus', 2], ['Toyota', 'Coaster', 2019, 'medium_bus', 2]] },
  { name: 'Gulf Crest Leasing', company: 'Gulf Crest Leasing LLC', sub: 'fleet', entity: 2, code: 'FLT-004', type: 'fleet', emirate: 'Dubai', email: 'service@gulfcrest.example.com',
    contact: 'Leasing operations', credit: 90000, fleet: [['Nissan', 'Sunny', 2024, 'sedan', 3], ['Mitsubishi', 'Attrage', 2023, 'sedan', 3], ['Toyota', 'Yaris', 2024, 'sedan', 2], ['Hyundai', 'Accent', 2023, 'sedan', 1]] },
  { name: 'Pioneer Courtesy Cars', company: 'Pioneer Car Service Center', sub: 'asset', entity: 3, code: 'AST-001', type: 'other', emirate: 'Dubai', email: 'courtesy@pioneer-demo.example.com',
    contact: 'Front desk', credit: 0, fleet: [['Toyota', 'Corolla', 2024, 'sedan', 1], ['Nissan', 'Sunny', 2023, 'sedan', 1], ['Kia', 'Picanto', 2024, 'sedan', 1]] },
  { name: 'Pioneer Recovery & Service Vans', company: 'Pioneer Car Service Center', sub: 'asset', entity: 3, code: 'AST-002', type: 'other', emirate: 'Dubai', email: 'recovery@pioneer-demo.example.com',
    contact: 'Recovery desk', credit: 0, fleet: [['Toyota', 'Hiace', 2022, 'medium_bus', 1], ['Mitsubishi', 'Canter', 2021, 'medium_truck', 1]] },
  { name: 'Group Motor Claims Desk', company: 'Gulf Crest Leasing LLC', sub: 'insurance', entity: 2, code: 'INS-001', type: 'insurance', emirate: 'Dubai', email: 'claims@gulfcrest.example.com',
    contact: 'Claims handler', credit: 80000, fleet: [['Toyota', 'Camry', 2022, 'sedan', 1], ['Nissan', 'X-Trail', 2023, 'suv', 1], ['Hyundai', 'Sonata', 2022, 'sedan', 1]] },
];

export const STAFF_CUSTOMERS = [
  { name: 'Hamdan Al Shamsi', email: 'hamdan.alshamsi@example.com', car: ['Honda', 'Civic', 2021, 'sedan'] },
  { name: 'Ravi Krishnan', email: 'ravi.krishnan@example.com', car: ['Toyota', 'Yaris', 2020, 'sedan'] },
  { name: 'Grace Mutua', email: 'grace.mutua@example.com', car: ['Suzuki', 'Swift', 2022, 'sedan'] },
];

// ── External customers ───────────────────────────────────────────────────
// Walk-ins: [full name, e-mail local part (null = none), emirate, cars [[make, model, year, type]]]
export const WALKINS = [
  ['خالد المنصوري', 'khalid.almansoori', 'Dubai', [['Toyota', 'Land Cruiser', 2022, 'suv']]],
  ['فاطمة الكعبي', 'fatima.alkaabi', 'Abu Dhabi', [['Lexus', 'RX', 2023, 'suv']]],
  ['سعيد النعيمي', null, 'Ajman', [['Nissan', 'Patrol', 2019, 'suv'], ['Toyota', 'Hilux', 2018, 'medium_truck']]],
  ['مريم الشامسي', 'mariam.alshamsi', 'Dubai', [['Hyundai', 'Tucson', 2023, 'crossover']]],
  ['عبدالله الحمادي', 'abdullah.alhammadi', 'Sharjah', [['Toyota', 'Prado', 2021, 'suv']]],
  ['Ahmed Al Suwaidi', 'ahmed.alsuwaidi', 'Dubai', [['GMC', 'Yukon', 2022, 'suv'], ['Toyota', 'Camry', 2020, 'sedan']]],
  ['Omar Haddad', 'omar.haddad', 'Dubai', [['Nissan', 'Altima', 2021, 'sedan']]],
  ['Layla Nasser', 'layla.nasser', 'Dubai', [['Kia', 'Sportage', 2022, 'crossover']]],
  ['Yousef Al Marri', 'yousef.almarri', 'Dubai', [['Lexus', 'LX', 2021, 'suv']]],
  ['Hessa Al Falasi', 'hessa.alfalasi', 'Dubai', [['Mercedes-Benz', 'GLE', 2022, 'suv']]],
  ['Tariq Mahmoud', 'tariq.mahmoud', 'Sharjah', [['Mitsubishi', 'Pajero', 2018, 'suv']]],
  ['Rania Khoury', 'rania.khoury', 'Dubai', [['Mazda', 'CX-5', 2021, 'crossover']]],
  ['Saif Al Ketbi', 'saif.alketbi', 'Abu Dhabi', [['Toyota', 'Fortuner', 2020, 'suv'], ['Nissan', 'X-Trail', 2022, 'suv']]],
  ['Noura Al Zaabi', 'noura.alzaabi', 'Abu Dhabi', [['Toyota', 'RAV4', 2023, 'crossover']]],
  ['Majid Al Dhaheri', 'majid.aldhaheri', 'Abu Dhabi', [['Chevrolet', 'Tahoe', 2020, 'suv']]],
  ['Hana Saleh', 'hana.saleh', 'Dubai', [['Honda', 'CR-V', 2022, 'crossover']]],
  ['Faisal Al Qasimi', 'faisal.alqasimi', 'Ras Al Khaimah', [['Jeep', 'Wrangler', 2021, 'suv']]],
  ['James Whitfield', 'james.whitfield', 'Dubai', [['Ford', 'Explorer', 2021, 'suv']]],
  ['Priya Raman', 'priya.raman', 'Dubai', [['Honda', 'Civic', 2022, 'sedan']]],
  ['Rahul Menon', 'rahul.menon', 'Sharjah', [['Toyota', 'Corolla', 2019, 'sedan'], ['Hyundai', 'Elantra', 2021, 'sedan']]],
  ['Sarah Collins', 'sarah.collins', 'Dubai', [['BMW', 'X5', 2022, 'suv']]],
  ['Maria Santos', 'maria.santos', 'Dubai', [['MG', 'ZS', 2023, 'crossover']]],
  ['Daniel Becker', 'daniel.becker', 'Dubai', [['Mercedes-Benz', 'C-Class', 2021, 'sedan']]],
  ['Aisha Siddiqui', 'aisha.siddiqui', 'Sharjah', [['Kia', 'Sorento', 2022, 'suv']]],
  ['Vikram Rao', 'vikram.rao', 'Dubai', [['Nissan', 'Sunny', 2020, 'sedan']]],
  ['Elena Petrova', 'elena.petrova', 'Dubai', [['Toyota', 'Camry', 2023, 'sedan']]],
  ['Jonathan Reyes', null, 'Ajman', [['Mitsubishi', 'Outlander', 2020, 'suv']]],
  ['Ayesha Khan', 'ayesha.khan', 'Dubai', [['Geely', 'Coolray', 2023, 'crossover'], ['Honda', 'Accord', 2019, 'sedan']]],
  ["Michael O'Brien", 'michael.obrien', 'Dubai', [['Ford', 'Ranger', 2022, 'medium_truck']]],
  ['Chen Wei', 'chen.wei', 'Dubai', [['Lexus', 'ES', 2022, 'sedan']]],
  ['Khalifa Al Nuaimi', 'khalifa.alnuaimi', 'Ajman', [['Nissan', 'Patrol', 2023, 'suv']]],
  ['Salma Haddad', 'salma.haddad', 'Dubai', [['Hyundai', 'Santa Fe', 2021, 'suv']]],
  ['Arjun Mehta', 'arjun.mehta', 'Dubai', [['Toyota', 'Corolla Cross', 2023, 'crossover']]],
  ['Olivia Grant', 'olivia.grant', 'Dubai', [['Jeep', 'Grand Cherokee', 2021, 'suv']]],
  ['محمد البلوشي', null, 'Sharjah', [['Toyota', 'Land Cruiser', 2020, 'suv'], ['Kia', 'Picanto', 2022, 'sedan']]],
  ['Reem Al Hashimi', 'reem.alhashimi', 'Abu Dhabi', [['Lexus', 'NX', 2023, 'crossover']]],
  ['Kevin Dsouza', 'kevin.dsouza', 'Dubai', [['Mitsubishi', 'Xpander', 2022, 'crossover']]],
  ['Fatima Zahra Benali', 'fz.benali', 'Dubai', [['Renault', 'Duster', 2021, 'suv']]],
  ['Thomas Keller', 'thomas.keller', 'Dubai', [['Mercedes-Benz', 'E-Class', 2020, 'sedan']]],
  ['Sana Rahimi', 'sana.rahimi', 'Sharjah', [['Suzuki', 'Ciaz', 2022, 'sedan']]],
];
/** The walk-in who gets a customer-portal login (DEMO_ACCOUNTS.md). */
export const PORTAL_CUSTOMER = 'Sarah Collins';

export const CORPORATE = [
  { name: 'Blue Horizon Facilities Management LLC', contact: 'Transport supervisor', email: 'fleet@bluehorizon-fm.example.com', emirate: 'Dubai', code: 'COR-001', credit: 40000,
    fleet: [['Toyota', 'Hiace', 2021, 'medium_bus'], ['Toyota', 'Hiace', 2022, 'medium_bus'], ['Toyota', 'Hiace', 2023, 'medium_bus'], ['Nissan', 'Urvan', 2020, 'medium_bus'], ['Mitsubishi', 'L200', 2021, 'medium_truck']] },
  { name: 'Marina Crest Hospitality LLC', contact: 'Chauffeur services', email: 'chauffeurs@marinacrest.example.com', emirate: 'Dubai', code: 'COR-002', credit: 30000,
    fleet: [['Lexus', 'ES', 2023, 'sedan'], ['Lexus', 'ES', 2023, 'sedan'], ['GMC', 'Yukon', 2022, 'suv']] },
  { name: 'Falcon Rent A Car LLC', contact: 'Workshop liaison', email: 'ops@falconrent.example.com', emirate: 'Sharjah', code: 'COR-003', credit: 35000,
    fleet: [['Nissan', 'Kicks', 2023, 'crossover'], ['Kia', 'Seltos', 2023, 'crossover'], ['Hyundai', 'Creta', 2024, 'crossover'], ['Toyota', 'Rush', 2022, 'suv'], ['Nissan', 'Sunny', 2024, 'sedan'], ['Toyota', 'Yaris', 2024, 'sedan']] },
];

export const INSURERS = [
  { name: 'Sandstone Motor Insurance', contact: 'Motor claims', email: 'claims@sandstone-insurance.example.com', code: 'INS-101',
    fleet: [['Toyota', 'Corolla', 2022, 'sedan'], ['Honda', 'Accord', 2021, 'sedan']] },
  { name: 'Palm Shield Takaful', contact: 'Claims desk', email: 'motor@palmshield.example.com', code: 'INS-102',
    fleet: [['Nissan', 'Altima', 2022, 'sedan'], ['Mazda', 'Mazda6', 2021, 'sedan']] },
  { name: 'Oasis General Insurance', contact: 'Motor claims unit', email: 'motorclaims@oasis-gi.example.com', code: 'INS-103',
    fleet: [['Kia', 'K5', 2023, 'sedan'], ['Hyundai', 'Elantra', 2022, 'sedan']] },
];

// ── VINs (ISO 3779 check digit) and plates ───────────────────────────────
const WMI = {
  'Toyota': ['JTM', 'JTD', 'JTE', 'MR0'], 'Lexus': ['JTH', 'JTJ'], 'Nissan': ['JN1', 'JN8', 'MNT'], 'Mitsubishi': ['JA4', 'MMB'],
  'Hyundai': ['KMH', 'MAL'], 'Kia': ['KNA', 'KND'], 'Honda': ['JHM', 'SHH'], 'Mazda': ['JM1', 'JM3'], 'Ford': ['1FM', '6FP'],
  'Chevrolet': ['1GN'], 'GMC': ['1GK'], 'BMW': ['WBA', '5UX'], 'Mercedes-Benz': ['WDD', '4JG'], 'Jeep': ['1C4'],
  'MG': ['LSJ'], 'Geely': ['L6T'], 'Suzuki': ['JS2', 'MA3'], 'Renault': ['VF1'],
};
const VIN_CHARS = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789';
const TRANSLIT = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
const YEAR_CODE = { 2015: 'F', 2016: 'G', 2017: 'H', 2018: 'J', 2019: 'K', 2020: 'L', 2021: 'M', 2022: 'N', 2023: 'P', 2024: 'R', 2025: 'S', 2026: 'T' };

export function makeVin(rng, make, year) {
  const wmi = rng.pick(WMI[make] || ['JTD']);
  const vds = Array.from({ length: 5 }, () => rng.pick(VIN_CHARS)).join('');
  const tail = (YEAR_CODE[year] || 'N') + rng.pick('ABCDEFGHJKLMNPRSTUVWXYZ0123456789') + rng.digits(6);
  const raw = wmi + vds + '0' + tail;
  const sum = [...raw].reduce((s, ch, i) => s + (/\d/.test(ch) ? Number(ch) : TRANSLIT[ch]) * WEIGHTS[i], 0);
  const check = sum % 11 === 10 ? 'X' : String(sum % 11);
  return raw.slice(0, 8) + check + raw.slice(9);
}

const DUBAI_CODES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'AA', 'BB', 'CC'];
const PLATE_CODES = {
  'Dubai': DUBAI_CODES, 'Abu Dhabi': ['1', '2', '4', '5', '6', '7', '8', '10', '11', '12', '13', '14', '15', '16', '17', '50'],
  'Sharjah': ['1', '2', '3'], 'Ajman': ['A', 'B', 'C', 'D', 'E'], 'Ras Al Khaimah': ['A', 'B', 'C', 'D', 'I', 'K'],
  'Umm Al Quwain': ['A', 'B', 'C', 'D'], 'Fujairah': ['A', 'B', 'C', 'D', 'E'],
};
export function makePlate(rng, emirate) {
  const code = rng.pick(PLATE_CODES[emirate] || DUBAI_CODES);
  const number = String(rng.int(emirate === 'Dubai' ? 10000 : 1000, 99999));
  return { plate_code: code, plate_number: `${code} ${number}`, plate_emirate: emirate };
}

export const COLOURS = ['White', 'White', 'White', 'Silver', 'Grey', 'Black', 'Black', 'Pearl White', 'Blue', 'Red', 'Beige', 'Dark Green'];

// ── Parts (each has a Genuine and an After-Market SKU; prices are selling prices, AED) ──
// key: [description, genuine part no., after-market part no., genuine price, after-market price, cost ratio]
export const PARTS = {
  oil:          ['Engine oil 5W-30 (5 L)',        '08880-83716', 'AM-OIL-5W30-5L', 210, 145],
  oil_filter:   ['Oil filter',                     '90915-YZZE1', 'AM-OF-2210',     48,  28],
  air_filter:   ['Air filter',                     '17801-0C010', 'AM-AF-3341',     115, 65],
  cabin_filter: ['Cabin AC filter',                '87139-0E040', 'AM-CF-1180',     95,  55],
  fuel_filter:  ['Fuel filter',                    '23300-0L041', 'AM-FF-0921',     140, 85],
  plugs:        ['Spark plugs (set of 4)',         '90919-01253', 'AM-SP-4420',     380, 220],
  pads_front:   ['Front brake pads',               '04465-0K290', 'AM-BP-6012',     460, 260],
  discs_front:  ['Front brake discs (pair)',       '43512-0K120', 'AM-BD-7730',     780, 430],
  pads_rear:    ['Rear brake pads',                '04466-0K090', 'AM-BP-6015',     380, 210],
  refrigerant:  ['AC refrigerant R134a',           '88899-60140', 'AM-AC-R134',     120, 95],
  compressor:   ['AC compressor',                  '88310-0K340', 'AM-ACC-9001',    2650, 1450],
  pag_oil:      ['Compressor oil PAG46',           '08885-02506', 'AM-PAG-46',      65,  45],
  battery:      ['Battery 70Ah',                   '28800-0K130', 'AM-BAT-70AH',    560, 390],
  tyre:         ['Tyre 265/65 R17',                'TY-26565R17-G', 'AM-TY-26565R17', 720, 460],
  shock:        ['Front shock absorber',           '48510-80B13', 'AM-SA-3320',     690, 390],
  atf:          ['ATF WS (1 L)',                   '08886-02305', 'AM-ATF-WS1',     52,  36],
  timing_kit:   ['Timing belt kit',                '13568-09130', 'AM-TBK-5510',    1250, 720],
  water_pump:   ['Water pump',                     '16100-09490', 'AM-WP-2280',     690, 380],
  coolant:      ['Coolant (4 L)',                  '08889-80140', 'AM-CL-4L',       85,  55],
  radiator:     ['Radiator',                       '16400-0T380', 'AM-RAD-8840',    1480, 760],
  alternator:   ['Alternator',                     '27060-0V090', 'AM-ALT-1450',    1890, 980],
  gasket:       ['Valve cover gasket',             '11213-0T020', 'AM-VCG-0331',    260, 140],
  wipers:       ['Wiper blades (pair)',            '85222-06210', 'AM-WB-2624',     120, 65],
  bumper_front: ['Front bumper cover',             '52119-0K931', 'AM-FBC-1120',    1850, 980],
  headlamp:     ['Headlamp assembly (RH)',         '81130-0K660', 'AM-HL-RH-0661',  2400, 1250],
  rad_support:  ['Radiator support',               '53205-0K080', 'AM-RS-0808',     1150, 620],
};

// ── The workshop's menu of jobs ──────────────────────────────────────────
// labour: [description, price]; parts: [[part key, qty]]; consumables: [[description, price]]
// type: JOB_TYPES key (technical report service type); cat: work_orders.service_category; hours: booked hours.
export const JOBS = {
  minor_service: { name: 'Minor service', type: 'service', cat: 'oil_change', dept: 'mechanical', hours: 1, labour: ['Minor service - labour', 180], parts: [['oil', 1], ['oil_filter', 1]],
    complaint: 'Due for the 10,000 km service.' },
  major_service: { name: 'Major service', type: 'service', cat: 'general_maintenance', dept: 'mechanical', hours: 3, labour: ['Major service - labour', 450], parts: [['oil', 1], ['oil_filter', 1], ['air_filter', 1], ['cabin_filter', 1], ['plugs', 1]],
    complaint: 'Due for the 40,000 km major service.' },
  fleet_pm: { name: 'Fleet preventive maintenance', type: 'service', cat: 'general_maintenance', dept: 'mechanical', hours: 2.5, labour: ['Preventive maintenance (PM-B) - labour', 380], parts: [['oil', 1], ['oil_filter', 1], ['fuel_filter', 1], ['air_filter', 1]],
    complaint: 'Scheduled preventive maintenance as per the fleet plan.' },
  brakes_front: { name: 'Front brakes', type: 'repair', cat: 'brake_repair', dept: 'mechanical', hours: 2, labour: ['Front brake pads & discs - labour', 280], parts: [['pads_front', 1], ['discs_front', 1]],
    complaint: 'Squealing noise when braking and the steering shakes when stopping.' },
  brakes_rear: { name: 'Rear brakes', type: 'repair', cat: 'brake_repair', dept: 'mechanical', hours: 1.5, labour: ['Rear brake pads - labour', 220], parts: [['pads_rear', 1]],
    complaint: 'Grinding noise from the rear wheels.' },
  ac_service: { name: 'AC service', type: 'repair', cat: 'other', dept: 'mechanical', hours: 1.5, labour: ['AC service & regas - labour', 180], parts: [['refrigerant', 1], ['cabin_filter', 1]],
    complaint: 'AC is not cooling enough in the afternoon.' },
  ac_compressor: { name: 'AC compressor', type: 'repair', cat: 'electrical', dept: 'electrical', hours: 4, labour: ['AC compressor replacement - labour', 450], parts: [['compressor', 1], ['pag_oil', 1], ['refrigerant', 1]],
    complaint: 'AC blowing hot air and a rattling noise from the engine bay with the AC on.' },
  diagnostic: { name: 'Engine diagnostic', type: 'diagnostic', cat: 'diagnostic', dept: 'electrical', hours: 1, labour: ['Computer diagnostic & road test', 150], parts: [],
    complaint: 'Engine check light is on.' },
  battery: { name: 'Battery replacement', type: 'repair', cat: 'electrical', dept: 'electrical', hours: 0.5, labour: ['Battery test & fitting', 50], parts: [['battery', 1]],
    complaint: 'Car struggles to start in the morning.' },
  tyres: { name: 'Tyres', type: 'service', cat: 'tire_service', dept: 'tyres', hours: 1.5, labour: ['Tyre fitting & balancing (x4)', 120], parts: [['tyre', 4]],
    complaint: 'Tyres worn — replace all four.' },
  alignment: { name: 'Wheel alignment', type: 'service', cat: 'tire_service', dept: 'tyres', hours: 1, labour: ['4-wheel alignment', 129], parts: [],
    complaint: 'Car pulls to the left on the highway.' },
  shocks: { name: 'Front suspension', type: 'repair', cat: 'general_maintenance', dept: 'mechanical', hours: 3, labour: ['Front shock absorbers - labour', 360], parts: [['shock', 2]],
    complaint: 'Knocking noise over speed bumps.' },
  atf: { name: 'Transmission service', type: 'service', cat: 'transmission', dept: 'mechanical', hours: 1.5, labour: ['Transmission fluid exchange - labour', 220], parts: [['atf', 8]],
    complaint: 'Gear changes feel harsh.' },
  timing: { name: 'Timing belt & water pump', type: 'repair', cat: 'engine_repair', dept: 'mechanical', hours: 6, labour: ['Timing belt & water pump - labour', 880], parts: [['timing_kit', 1], ['water_pump', 1], ['coolant', 1]],
    complaint: 'Due for the timing belt; slight coolant smell.' },
  radiator: { name: 'Radiator', type: 'repair', cat: 'engine_repair', dept: 'mechanical', hours: 3, labour: ['Radiator replacement - labour', 380], parts: [['radiator', 1], ['coolant', 1]],
    complaint: 'Temperature gauge going high in traffic; coolant leak under the car.' },
  alternator: { name: 'Alternator', type: 'repair', cat: 'electrical', dept: 'electrical', hours: 2.5, labour: ['Alternator replacement - labour', 320], parts: [['alternator', 1]],
    complaint: 'Battery warning light on while driving.' },
  oil_leak: { name: 'Oil leak', type: 'repair', cat: 'engine_repair', dept: 'mechanical', hours: 2.5, labour: ['Valve cover gasket - labour', 420], parts: [['gasket', 1]],
    complaint: 'Burning oil smell and oil marks on the parking floor.' },
  wipers: { name: 'Wipers', type: 'other', cat: 'other', dept: 'mechanical', hours: 0.3, labour: ['Wiper blades fitting', 40], parts: [['wipers', 1]],
    complaint: 'Wipers smearing the windscreen.' },
  bumper: { name: 'Rear bumper repair', type: 'bodywork', cat: 'bodywork', dept: 'body_paint', hours: 8, labour: ['Rear bumper repair & paint - labour', 950], parts: [], consumables: [['Paint & materials', 380]],
    complaint: 'Scratches and a dent on the rear bumper (parking).' },
  accident: { name: 'Front-end accident repair', type: 'accident', cat: 'bodywork', dept: 'body_paint', hours: 16, labour: ['Accident repair - body & paint labour', 3200], parts: [['bumper_front', 1], ['headlamp', 1], ['rad_support', 1]], consumables: [['Paint & materials', 650]],
    complaint: 'Front-end collision damage (insurance claim) — bumper, right headlamp and radiator support.' },
};

/** Which jobs suit which kind of car / account (for the history). */
export const JOB_MIX = {
  taxi:      [['minor_service', 6], ['brakes_front', 2], ['tyres', 1], ['ac_service', 2], ['alignment', 1], ['brakes_rear', 1], ['wipers', 1]],
  fleet4x4:  [['fleet_pm', 6], ['tyres', 2], ['shocks', 1], ['brakes_front', 2], ['alignment', 1], ['battery', 1], ['ac_service', 1]],
  bus:       [['fleet_pm', 5], ['ac_service', 3], ['brakes_front', 2], ['tyres', 1], ['alternator', 1]],
  leasing:   [['minor_service', 5], ['major_service', 1], ['brakes_front', 1], ['bumper', 1], ['tyres', 1], ['ac_service', 1], ['wipers', 1]],
  private:   [['minor_service', 5], ['major_service', 2], ['brakes_front', 2], ['ac_service', 3], ['diagnostic', 2], ['battery', 2], ['tyres', 1], ['alignment', 1], ['shocks', 1],
              ['atf', 1], ['timing', 0.5], ['radiator', 0.7], ['alternator', 0.7], ['oil_leak', 1], ['ac_compressor', 0.6], ['bumper', 0.8], ['wipers', 1]],
  insurance: [['accident', 3], ['bumper', 3]],
};

/** The QC checklist's three points (lib/workflow.js QC_CHECKLIST). */
export const QC_OK = [
  { key: 'issue_repaired', item: 'Vehicle issue has been repaired correctly', passed: true },
  { key: 'test_drive', item: 'Test drive', passed: true },
  { key: 'other_issues', item: 'Any other issues or comments', passed: true, notes: '' },
];

export const QC_COMMENTS = ['', '', '', 'Wiper blades worn — advised the customer.', 'Rear tyres at 3 mm — advised replacement at next visit.',
  'Cabin filter dirty — advised.', 'Slight vibration at 120 km/h — balancing advised.', 'All good on the road test.'];

export const NPS_REASONS = {
  promoter: ['Quick and honest service, they explained everything.', 'Car was ready on time and washed. Thank you!', 'Great advisor, kept me updated on WhatsApp.',
    'Fair prices compared to the dealer.', 'The estimate link made approving easy.', 'Very professional team, will come back.'],
  passive: ['Good work but the wait was a bit long.', 'Service was fine, parking was difficult.', 'OK overall, price slightly high.'],
  detractor: ['Car was not ready when promised.', 'Same noise came back after two days.', 'Had to call twice to get an update.'],
};
