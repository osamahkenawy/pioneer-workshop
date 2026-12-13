"""
Real data import (13 Dec 2026): the client's spreadsheets → SQL for car_workshop.

  python3 -I build_sql.py <folder with the .xlsx files> [workshop_id] > import.sql
  mysql car_workshop < import.sql

Reads (stdlib only, see xlsx.py):
  EMP.xlsx          technicians of the Abu Dhabi branch
  EMP AL AIN.xlsx   the Al Ain branch: technicians and staff with no login
  LABOR CODE.xlsx   labour codes, one sheet per model (Act ID, minutes, price)
  Item master latest.xlsx   the parts catalogue (Orbits ID, part number, …)

What the SQL does (safe to run again; needs migration 20261213_real_data.sql):
  · technicians: a profile whose name matches is updated (branch, trade, on);
    a new name is added; every other technician profile without a login is
    switched off (is_active = 0), never deleted. Duplicate names keep the
    oldest profile on.
  · staff with no login → hr_staff.
  · org chart: boxes of switched-off technicians come off; each imported
    person gets one box (Abu Dhabi technicians under the Workshop Foreman,
    Al Ain under the Al Ain foreman, Al Ain staff under the Workshop Manager).
  · labour codes → operations_master (code = MAKE-MODEL-ACTID, upserted).
  · item master → parts_catalogue (by Orbits ID, upserted).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xlsx import read  # noqa: E402

FOLDER = sys.argv[1]
W = int(sys.argv[2]) if len(sys.argv) > 2 else 1


def clean(v):
    return ' '.join(str(v).replace('\xa0', ' ').split()) if v not in (None, '') else ''


def q(v):
    """A MySQL literal: NULL, a number, or a quoted string."""
    if v is None or v == '':
        return 'NULL'
    if isinstance(v, (int, float)):
        return repr(round(v, 4)) if isinstance(v, float) else str(v)
    return "'" + str(v).replace('\\', '\\\\').replace("'", "''") + "'"


def num(v):
    try:
        return float(clean(v).replace(',', ''))
    except ValueError:
        return None


def sheets(name):
    return read(os.path.join(FOLDER, name))


def table(rows):
    hdr = [clean(c) for c in rows[0]]
    out = []
    for r in rows[1:]:
        if not any(c not in (None, '') for c in r):
            continue
        r = list(r) + [None] * (len(hdr) - len(r))
        out.append({h: clean(c) for h, c in zip(hdr, r) if h})
    return out


out = []
emit = out.append
emit('SET NAMES utf8mb4;')
emit('START TRANSACTION;')

# ── People ────────────────────────────────────────────────────────────
SPECIALTY = {'MECHANIC': 'general', 'PAINTER': 'bodywork', 'DENTER': 'bodywork',
             'ELECTRICIAN': 'electrical', 'TYRE TECHNICIAN': 'tires'}
TRADE_TITLE = {'MECHANIC': 'Mechanic', 'PAINTER': 'Painter', 'DENTER': 'Denter',
               'ELECTRICIAN': 'Electrician', 'TYRE TECHNICIAN': 'Tyre Technician'}
STAFF_DEPT = {'SERVICE ADVISOR': 'Reception', 'FORE MAN': 'Workshop', 'CASHIER': 'Accounts',
              'SECURITY': 'Security', 'STORE': 'Store', 'DRIVER': 'Operations', 'CLEANING STAFF': 'Facilities'}
STAFF_TITLE = {'SERVICE ADVISOR': 'Service Advisor', 'FORE MAN': 'Foreman', 'CASHIER': 'Cashier',
               'SECURITY': 'Security Guard', 'STORE': 'Store Keeper', 'DRIVER': 'Driver', 'CLEANING STAFF': 'Cleaner'}
BRANCH_NAME = {'abu-dhabi': 'Abu Dhabi', 'al-ain': 'Al Ain'}

techs, staff = [], []
for fname, branch in (('EMP.xlsx', 'abu-dhabi'), ('EMP AL AIN.xlsx', 'al-ain')):
    (_, rows), = sheets(fname)
    for d in table(rows):
        name = clean(d.get('Tech. Name'))
        cat = clean(d.get('Category')).lower()
        job = clean(d.get('Work Designatio')).upper()
        if not name:
            continue
        if cat == 'technician':
            if job not in SPECIALTY:
                raise SystemExit(f'Unknown trade {job!r} for {name}')
            techs.append((name, branch, job))
        else:
            if job not in STAFF_TITLE:
                raise SystemExit(f'Unknown job {job!r} for {name}')
            staff.append((name, branch, job))

emit('CREATE TEMPORARY TABLE imp_tech (name VARCHAR(160), name_key VARCHAR(160), branch_code VARCHAR(30), trade VARCHAR(60), specialty VARCHAR(20));')
emit('INSERT INTO imp_tech VALUES ' + ',\n'.join(
    f'({q(n)}, {q(n.upper())}, {q(b)}, {q(t)}, {q(SPECIALTY[t])})' for n, b, t in techs) + ';')

# Match by name: the oldest profile with that name is the person.
emit(f'''CREATE TEMPORARY TABLE imp_match AS
  SELECT i.name_key, MIN(m.id) AS mechanic_id FROM imp_tech i
    JOIN mechanics m ON m.workshop_id = {W} AND UPPER(TRIM(m.full_name)) = i.name_key
   GROUP BY i.name_key;''')
emit(f'''UPDATE mechanics m JOIN imp_match x ON x.mechanic_id = m.id JOIN imp_tech i ON i.name_key = x.name_key
   SET m.branch_code = i.branch_code, m.trade = i.trade, m.specialty = i.specialty, m.is_active = 1;''')
emit(f'''INSERT INTO mechanics (workshop_id, branch_code, full_name, phone, specialty, trade, status, is_active, rating, total_jobs_completed)
  SELECT {W}, i.branch_code, i.name, '', i.specialty, i.trade, 'offline', 1, 5.00, 0 FROM imp_tech i
   WHERE NOT EXISTS (SELECT 1 FROM imp_match x WHERE x.name_key = i.name_key);''')
emit(f'''CREATE TEMPORARY TABLE imp_ids AS
  SELECT MIN(m.id) AS id, i.name_key, i.branch_code, i.trade FROM imp_tech i
    JOIN mechanics m ON m.workshop_id = {W} AND UPPER(TRIM(m.full_name)) = i.name_key
   GROUP BY i.name_key, i.branch_code, i.trade;''')
# Everyone else without a login: switched off (a login's profile is someone's account; left alone).
emit(f'''UPDATE mechanics SET is_active = 0
 WHERE workshop_id = {W} AND user_id IS NULL AND id NOT IN (SELECT id FROM imp_ids);''')

emit('INSERT INTO hr_staff (workshop_id, full_name, job_title, department, branch_code) VALUES ' + ',\n'.join(
    f'({W}, {q(n)}, {q(STAFF_TITLE[j])}, {q(STAFF_DEPT[j])}, {q(b)})' for n, b, j in staff)
    + '\n  ON DUPLICATE KEY UPDATE job_title = VALUES(job_title), department = VALUES(department), is_active = 1;')

# ── Org chart ────────────────────────────────────────────────────────
emit(f'''DELETE p FROM hr_positions p JOIN mechanics m ON m.id = p.person_id
 WHERE p.workshop_id = {W} AND p.person_type = 'mechanic' AND m.is_active = 0;''')
emit(f"SET @wm := (SELECT id FROM hr_positions WHERE workshop_id = {W} AND title = 'Workshop Manager' ORDER BY id LIMIT 1);")
emit(f"SET @top := (SELECT id FROM hr_positions WHERE workshop_id = {W} AND parent_id IS NULL ORDER BY id LIMIT 1);")
emit("SET @wm := COALESCE(@wm, @top);")
emit(f"SET @fm := COALESCE((SELECT id FROM hr_positions WHERE workshop_id = {W} AND title = 'Workshop Foreman' ORDER BY id LIMIT 1), @wm);")

# Al Ain staff: one box each under the Workshop Manager (the foreman's box first: the Al Ain technicians report to it).
for n, b, j in sorted(staff, key=lambda s: s[2] != 'FORE MAN'):
    title = f'{STAFF_TITLE[j]} · {BRANCH_NAME[b]}'
    emit(f'''SET @sid := (SELECT id FROM hr_staff WHERE workshop_id = {W} AND full_name = {q(n)} AND branch_code = {q(b)});''')
    emit(f'''INSERT INTO hr_positions (workshop_id, title, department, parent_id, person_type, person_id, sort_order)
  SELECT {W}, {q(title)}, {q(STAFF_DEPT[j])}, @wm, 'staff', @sid, 50 FROM DUAL
   WHERE NOT EXISTS (SELECT 1 FROM hr_positions WHERE workshop_id = {W} AND person_type = 'staff' AND person_id = @sid);''')
emit(f'''SET @alain_fm := (SELECT p.id FROM hr_positions p JOIN hr_staff s ON s.id = p.person_id
  WHERE p.workshop_id = {W} AND p.person_type = 'staff' AND s.branch_code = 'al-ain' AND s.job_title = 'Foreman' ORDER BY p.id LIMIT 1);''')
emit("SET @alain_fm := COALESCE(@alain_fm, @fm);")

# Technicians: an existing box gets the new title and parent; a new person gets a box.
for branch, parent in (('abu-dhabi', '@fm'), ('al-ain', '@alain_fm')):
    for trade, title in TRADE_TITLE.items():
        t = f'{title} · {BRANCH_NAME[branch]}'
        emit(f'''UPDATE hr_positions p JOIN imp_ids i ON i.id = p.person_id AND p.person_type = 'mechanic'
   SET p.title = {q(t)}, p.department = 'Workshop', p.parent_id = {parent}
 WHERE p.workshop_id = {W} AND i.branch_code = {q(branch)} AND i.trade = {q(trade)};''')
        emit(f'''INSERT INTO hr_positions (workshop_id, title, department, parent_id, person_type, person_id, sort_order)
  SELECT {W}, {q(t)}, 'Workshop', {parent}, 'mechanic', i.id, 100 FROM imp_ids i
   WHERE i.branch_code = {q(branch)} AND i.trade = {q(trade)}
     AND NOT EXISTS (SELECT 1 FROM hr_positions p WHERE p.workshop_id = {W} AND p.person_type = 'mechanic' AND p.person_id = i.id);''')

# ── Labour codes ─────────────────────────────────────────────────────
labour = []
for sheet, rows in sheets('LABOR CODE.xlsx'):
    for d in table(rows):
        act = clean(d.get('Act ID')).upper()
        mm = clean(d.get('Make/Model'))
        if not act or not mm:
            continue
        make, _, model = mm.partition(' ')
        mins = num(d.get('Std Mins'))
        price = num(d.get('Rate P/Hr'))  # the job's price at AED 95/h, despite the heading
        activity = clean(d.get('Activity'))
        hours = round(mins / 60, 2) if mins else None
        rate = round(price / (mins / 60), 2) if (price is not None and mins) else None
        review = 1 if ('TO BE EDITED' in activity.upper() or not mins or price is None) else 0
        code = f'{make}-{model}-{act}'.upper().replace(' ', '-')[:50]
        labour.append((code, act, activity, make, model, clean(d.get('Vehicle Type')), clean(d.get('Department')),
                       clean(d.get('Division')), clean(d.get('Veh. System')), clean(d.get('Repair Grp')),
                       clean(d.get('Bill Type')), hours, int(mins) if mins else None, price, rate, review))
cols = ('code, act_id, name, vehicle_make, vehicle_model, vehicle_type, category, division, vehicle_system, repair_group, '
        'bill_type, standard_hours, std_minutes, price_aed, labour_rate_override, needs_review')
emit(f'INSERT INTO operations_master (workshop_id, {cols}, source, is_active) VALUES ' + ',\n'.join(
    '(' + ', '.join([str(W)] + [q(v) for v in r] + ["'LABOR CODE.xlsx'", '1']) + ')' for r in labour)
    + '''
  ON DUPLICATE KEY UPDATE act_id = VALUES(act_id), name = VALUES(name), vehicle_make = VALUES(vehicle_make),
    vehicle_model = VALUES(vehicle_model), vehicle_type = VALUES(vehicle_type), category = VALUES(category),
    division = VALUES(division), vehicle_system = VALUES(vehicle_system), repair_group = VALUES(repair_group),
    bill_type = VALUES(bill_type), standard_hours = VALUES(standard_hours), std_minutes = VALUES(std_minutes),
    price_aed = VALUES(price_aed), labour_rate_override = VALUES(labour_rate_override),
    needs_review = VALUES(needs_review), source = VALUES(source), is_active = 1;''')

# ── Item master ──────────────────────────────────────────────────────
(_, rows), = sheets('Item master latest.xlsx')
NA = {'not applicable', 'n/a', 'na', 'unk', ''}
na = lambda v: None if clean(v).lower() in NA else clean(v)
year = lambda v: int(num(v)) if num(v) is not None else None
parts = []
for d in table(rows):
    oid = clean(d.get('Orbits ID'))
    if not oid:
        continue
    parts.append((oid, clean(d.get('Item Code-Part No.'))[:60] or None, clean(d.get('Short Description'))[:120],
                  clean(d.get('Long Description'))[:255], na(d.get('Veh. Make')), na(d.get('Veh. Brand')),
                  na(d.get('Veh. System')), na(d.get('Repair Grp')), na(d.get('Item Type')), na(d.get('OEM')),
                  na(d.get('OEM Brand')), na(d.get('Supplier')), na(d.get('Origin')), na(d.get('Warranty')),
                  year(d.get('Model Fr.')), year(d.get('Model To')), clean(d.get('Pakage Code'))[:60] or None,
                  clean(d.get('Pur. Unit')) or None, num(d.get('Factor')), clean(d.get('Stk Unit')) or None,
                  clean(d.get('Stock type')) or None, clean(d.get('Stk A/c')) or None, clean(d.get('Consum A/c')) or None))
pcols = ('orbits_id, part_number, short_desc, long_desc, vehicle_make, vehicle_model, vehicle_system, repair_group, '
         'item_type, oem, oem_brand, supplier, origin, warranty, model_from, model_to, package_code, purchase_unit, '
         'unit_factor, stock_unit, stock_type, stock_account, consumption_account')
upd = ', '.join(f'{c.strip()} = VALUES({c.strip()})' for c in pcols.split(',')[1:])
for i in range(0, len(parts), 500):
    emit(f'INSERT INTO parts_catalogue (workshop_id, {pcols}) VALUES ' + ',\n'.join(
        '(' + ', '.join([str(W)] + [q(v) for v in r]) + ')' for r in parts[i:i + 500])
        + f'\n  ON DUPLICATE KEY UPDATE {upd}, is_active = 1;')

emit('COMMIT;')
print('\n'.join(out))
print(f'-- technicians {len(techs)}, staff {len(staff)}, labour codes {len(labour)}, parts {len(parts)}', file=sys.stderr)
