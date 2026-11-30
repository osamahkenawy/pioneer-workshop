# Pioneer Car Service Center — deploy the 23–30 Nov update

These are instructions for the assistant that runs the deployment. The machine
should run the **18 Nov update** (commit `fe65b81`, "Client feedback (18 Nov)…").
This update brings the 27 Nov client feedback, the WS2 / ADNOC demo features
(customer inbox, workshop capacity, integrations hub), the simpler screens of
30 Nov (one-screen work order and job card pages, grouped sidebar, compact
Vehicle Status Board), job types in Settings, one part type per job on
estimates, and the new **HR module** (org chart, attendance, transfers).
It has **eight new migrations**, all safe to run twice. **No new packages.**
No new settings are required (the optional ones are listed at the end).

| | |
|---|---|
| Repository | https://github.com/osamahkenawy/pioneer-workshop (private) |
| Branch | `fix/job-card-leaks` — **not** `main` |
| New commits | the latest three on the branch: **"Deploy guide (30 Nov)…"**, **"Technical report: parts with quantity…"** and **"Client feedback (27 Nov) and 30 Nov update"** |
| Previous commit (for a rollback) | `fe65b81` |
| Database migrations | 8 new files, in order — all safe to run twice |
| New packages / required settings | none |
| Previous deploy guide | `docs/DEPLOY_UPDATE_2026-11-18_feedback.md` |

---

## Rules for the assistant

1. Read this whole file first, tell the user the plan and **wait for their OK**.
2. **Back up first** (step 1) and show the user the backup file name.
3. **Stop at the first error** and show it to the user — don't improvise fixes.
4. **Never print, copy or commit** `car-workshop-backend/.env` or any password.
   Let the user type the MySQL password at the prompt.
5. **Never run the QA test scripts** (`car-workshop-backend/scripts/qa/*.mjs`) on
   this machine — they create test users and **delete data**.
6. **Never run the demo scripts** (`car-workshop-backend/scripts/demo/*.mjs`)
   unless the user asks for the demo workshop in step 9, in their own words.
7. Don't use `deploy/deploy-server.sh` (outdated), and don't add
   `ESTIMATE_APPROVAL_REQUIRED` to the `.env`.
8. **Don't fix code on the server.** If something is broken, stop and tell the
   user — fixes are made on the developer's machine and pushed.
9. Commands below run from the clone folder `pioneer-workshop/`. Replace
   `<DB_USER>` and `<DB_NAME>` with the values in `car-workshop-backend/.env`
   (`DB_USER`, `DB_NAME`) — read only those two keys, never print the file.

---

## 0. Check the machine

```bash
git branch --show-current && git log --oneline -1 && git status --short
```

- It should be on `fix/job-card-leaks` at `fe65b81` ("Client feedback (18 Nov)…").
  If it is at an older commit, tell the user which one — this update includes
  the earlier ones, so it can go on top after their OK (and step 3 then also
  needs the older migrations: the API log in step 5 names any that are missing).
- `git status` must show no local changes (and `git log origin/fix/job-card-leaks..HEAD`
  no local commits). If it does, stop and ask the user.

## 1. Back up the database

```bash
mysqldump -u <DB_USER> -p --single-transaction --routines <DB_NAME> > backup_$(date +%F_%H%M).sql
```

Check the file exists and is not empty (`ls -lh backup_*.sql`), then show the
user its name and size.

## 2. Get the new code

```bash
git fetch origin && git checkout fix/job-card-leaks && git pull --ff-only
```

```bash
git log --oneline -4
```

From the top, the four lines must start with:
1. **"Deploy guide (30 Nov)"** (this guide)
2. **"Technical report: parts with quantity"**
3. **"Client feedback (27 Nov) and 30 Nov update"**
4. "Client feedback (18 Nov)" — the commit the server ran before.

If not, stop and tell the user.

## 3. Run the migrations, in this order (ask the user first)

```bash
cd car-workshop-backend/src/migrations
for f in 20261123_integration_messages.sql 20261123_integrations_hub.sql 20261123_channel_inbox.sql \
         20261123_capacity.sql 20261123_integrations_module.sql 20261127_feedback.sql \
         20261130_job_part_type.sql 20261130_hr.sql; do
  echo "== $f"; mysql -u <DB_USER> -p <DB_NAME> < "$f" || { echo "STOPPED at $f"; break; }
done
cd ../../..
```

(It asks for the password once per file. If one fails, stop and show the user.)

| Migration | What it does |
|---|---|
| `20261123_integration_messages.sql` | the integrations message log (`integration_messages`) |
| `20261123_integrations_hub.sql` | the connectors of the integrations hub (`integration_connectors`) |
| `20261123_channel_inbox.sql` | the customer inbox (`channel_conversations`, `channel_messages`), the value `social` for an enquiry's contact method, the Inbox menu for advisors and managers |
| `20261123_capacity.sql` | technician leave (`technician_leave`) for the workshop capacity planner; its menu |
| `20261123_integrations_module.sql` | the Integrations hub menu for the Workshop Manager |
| `20261127_feedback.sql` | the 27 Nov feedback: an entity's Service Advisor, an entity's contacts, a work order's Service Advisor and "vehicle received", Inspection job card converted / stopped, the technical inspection method, terms accepted on estimates, invoice approval by the customer, gate passes issued / released, and the **Quality Analyst** and **Security Guard** roles |
| `20261130_job_part_type.sql` | `estimate_lines.part_type` — one part type per job on an estimate |
| `20261130_hr.sql` | the HR module: `hr_positions` (org chart), `hr_transfers`, `hr_attendance`; the HR menu for the Workshop Manager |

### Check the results

```sql
SELECT 'integration_messages' AS item, COUNT(*) AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'integration_messages'
UNION ALL SELECT 'integration_connectors', COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'integration_connectors'
UNION ALL SELECT 'channel_conversations', COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'channel_conversations'
UNION ALL SELECT 'technician_leave', COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'technician_leave'
UNION ALL SELECT 'technical_inspections.inspection_method', COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'technical_inspections' AND column_name = 'inspection_method'
UNION ALL SELECT 'estimate_lines.part_type', COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'estimate_lines' AND column_name = 'part_type'
UNION ALL SELECT 'hr_positions', COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'hr_positions'
UNION ALL SELECT 'hr_attendance', COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'hr_attendance';
```

**Every line must be 1.**

## 4. Build and publish the frontend

```bash
cd car-workshop-frontend
npm run build
sudo cp -r dist/. /var/www/car-workshop/frontend/
cd ..
```

(Use the nginx root found earlier if it is not `/var/www/car-workshop/frontend/`.
A warning that a chunk is larger than 2000 kB is normal.)

## 5. Restart the API

```bash
pm2 restart car-workshop-backend
pm2 logs car-workshop-backend --lines 40
```

The log must show `listening on port …` and **`✅ Database schema up to date`**.
If it shows `❌ DATABASE MIGRATIONS MISSING`, it lists each missing file —
stop and show the user (an older migration may never have run on this server;
run the files it names, after the user's OK).

## 6. Quick test (with the user's real staff logins — don't create test accounts)

Everyone reloads once (Ctrl+Shift+R, or Cmd+Shift+R on a Mac). Look, then
close — don't change real records.

1. **Sidebar:** groups Work, Status boards, CRM, Management, Masters, HR,
   System; Work orders opens to Work orders, Inspection job cards, Job cards,
   Technical inspection, Technical reports, Estimates… No row of tabs across the
   top of pages. Management has **Appointments** and Workshop capacity.
2. **Work Orders:** a click on a row opens the work order page. It fits one
   screen: header, job cards on the left, customer / vehicle / job / amounts on
   the right, and its own tabs (Work order, Job cards, Estimates, Technical
   report, Warranty claims, Timeline, Items).
3. **Job card page:** an **Assign technicians** button at the top when the job
   is at Step 6.
4. **Vehicle Status Board:** one header line, search + Filters + Late only, the
   board fills the screen.
5. **Estimates → New / Edit:** each job has **Part type: Genuine / After-Market
   / Used**; there is no "customer's parts preference" box any more.
6. **Settings → Categories → Job types:** the six standard types, Active.
7. **HR → Org chart:** "No org chart yet — Start from roles & teams" (don't
   click it unless the user wants the chart built now). **HR → Attendance** and
   **HR → Transfers** open.
8. **Inbox** and **Integrations hub** open (sandbox: nothing is sent outside).

## 7. Report back to the user

The backup file name, the commit deployed (`git log --oneline -1`), the step 3
check (all = 1), the `Database schema up to date` line, and the quick-test
results.

## 8. Rollback (if something goes wrong)

```bash
git checkout fe65b81
cd car-workshop-frontend && npm run build && sudo cp -r dist/. /var/www/car-workshop/frontend/ && cd ..
pm2 restart car-workshop-backend
```

The migrations only add tables, columns, enum values, roles and menu modules
that the previous version ignores — leave them.

## 9. Optional — the demo workshop (ONLY if the user asks for it)

`car-workshop-backend/scripts/demo/build-demo.mjs` creates (or rebuilds) a
**separate** workshop, "Pioneer Car Service Center — Demo" (slug
`pioneer-demo`), with invented customers, vehicles, jobs, inbox messages and
integration traffic, and demo staff accounts. It never touches any other
workshop. It writes the demo logins to `DEMO_ACCOUNTS.md` **outside** the
repository (two folders up), never prints the password, and refuses to run
when `DB_HOST` in `.env` is not `localhost` / `127.0.0.1`.

Only with the user's explicit OK, and after the backup:

```bash
cd car-workshop-backend
FRONTEND_URL=https://workshop.pioneeruae.com DEMO_API=http://localhost:<API_PORT>/api node scripts/demo/build-demo.mjs
cd ..
```

(`<API_PORT>` = the port the API listens on, from the pm2 log. Run it once:
the customer approval links allow 120 requests per 15 minutes, so a second run
within 15 minutes leaves some jobs unapproved — the script says so.)
`node scripts/demo/build-demo.mjs --reset-only` removes the demo workshop again.

---

## Before the workshop uses it (tell the user)

- **Job types:** Settings → Categories → Job types — rename, add (e.g. the
  options Mr Attia confirms) or switch off. A type in use can only be
  switched off.
- **HR:** HR → Org chart → **Start from roles & teams** builds the first chart
  from the people already in the system; change it from there. Give the HR
  module to other roles (e.g. Supervisor, to record attendance) in Settings →
  Roles.
- **Quality Analyst / Security Guard:** new roles for the QC and the gate —
  create those users in Settings → Users.
- **Optional settings** (`.env`, only when going live): `META_VERIFY_TOKEN` and
  `META_APP_SECRET` for the real WhatsApp / Instagram / Facebook webhook,
  `CHANNELS_WORKSHOP_ID` to route those messages to a workshop,
  `INTEGRATIONS_SECRET_KEY` for the connectors' stored credentials (defaults to
  the JWT secret). Without them the inbox and integrations run in sandbox.

---

## What changed in this update (for the user)

- **27 Nov client feedback:** internal customers (Service Advisor, vehicle
  received, Inspection job card → Main job card or stop), the technical
  inspection method, the technical report shows only the jobs, the Store prices
  parts (the advisor only names them), estimates with terms and whole-job
  decisions, several recipients at an entity, parts requested automatically
  after approval, Quality Analyst, invoice approval by the customer, gate pass
  issued by the advisor and released by Security, status chips for estimate /
  job card / car.
- **WS2 demo features:** customer inbox (WhatsApp, Instagram, Facebook,
  website, phone), workshop capacity planner (technicians × bays, leave),
  integrations hub (ADNOC ERP, fleet, TAMM, Meta, vendors… in sandbox), TAMM
  check on a vehicle, vendor check in the Store.
- **30 Nov:** one-screen work order and job card pages with the job's own tabs
  and an Assign technicians button; a click on a list row opens the page; a
  grouped sidebar (Bookings → Management → Appointments); a compact Vehicle
  Status Board; job types managed in Settings; one part type per job on
  estimates; the HR module — org chart of staff and technicians, attendance
  (a technician absent or on leave is counted out by the capacity planner),
  transfers with history.
- **Technical report:** each job lists its parts with the quantity (no part
  number), printed too, and carried into the estimate; the Pioneer logo on the
  report and its print-out. The estimate form has no part number box.
