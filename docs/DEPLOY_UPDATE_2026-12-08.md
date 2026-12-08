# Pioneer Car Service Center — deploy the 8 Dec update

These are instructions for the assistant that runs the deployment. The machine
should run the **30 Nov update** (commit `73a88bf`, "Deploy guide (30 Nov)…")
on branch `fix/job-card-leaks`. The server **stays on `fix/job-card-leaks`**:
the branch now also carries this update (fast-forwarded from
`feature/customers-orbit-website-booking`). The update is the 30 Nov code plus:

- **Customers:** a customer is Active when they have an open Main job card; a
  redesigned customer drawer; the new-customer form is retail only.
- **No B2B customers created outside ORBIT:** the B2B options are gone from the
  new-customer form, the work order wizard, enquiry conversion and the
  receiving desk (B2B customers come from ORBIT).
- **Website booking API** for pioneeruae.com (`/api/v1/services`, `/branches`,
  `/availability`, `/bookings…`), a "Website bookings" API key level, the
  `appointment.*` webhooks, and website bookings shown on Appointments.

It has **one new migration**, safe to run twice. **No new packages. No new
required settings.**

| | |
|---|---|
| Repository | https://github.com/osamahkenawy/pioneer-workshop (private) |
| Branch | `fix/job-card-leaks` — **not** `main` (same as before) |
| New commits | the eight after `73a88bf`, the newest being **"Deploy guide (8 Dec): server stays on fix/job-card-leaks"** |
| Previous commit (for a rollback) | `73a88bf` |
| Database migrations | 1 new file: `20261208_website_bookings.sql` (safe to run twice) |
| New packages / required settings | none |
| Previous deploy guide | `docs/DEPLOY_UPDATE_2026-11-30.md` |

---

## Rules for the assistant

1. Read this whole file first, tell the user the plan and **wait for their OK**.
2. **Back up first** (step 1) and show the user the backup file name.
3. **Stop at the first error** and show it to the user — don't improvise fixes.
4. **Never print, copy or commit** `car-workshop-backend/.env` or any password.
   Let the user type the MySQL password at the prompt.
5. **Never run the QA test scripts** (`car-workshop-backend/scripts/qa/*.mjs`) or
   the demo scripts (`car-workshop-backend/scripts/demo/*.mjs`) — they create
   test users and **delete data**.
6. Don't use `deploy/deploy-server.sh` (outdated).
7. **Don't fix code on the server.** If something is broken, stop and tell the
   user — fixes are made on the developer's machine and pushed.
8. **Don't create API keys or webhooks** during the deploy. Pioneer creates
   them later on the API Keys page, once HTTPS is confirmed (see the end).
9. Commands run from the clone folder `pioneer-workshop/`. Replace `<DB_USER>`
   and `<DB_NAME>` with the values of `DB_USER` and `DB_NAME` in
   `car-workshop-backend/.env` — read only those two keys, never print the file.

---

## 0. Check the machine

```bash
git branch --show-current && git log --oneline -1 && git status --short
```

- It should be on `fix/job-card-leaks` at `73a88bf` ("Deploy guide (30 Nov)…").
  If it is at an older commit, stop and tell the user which one (the older
  guides' migrations must have run first).
- `git status` must show no local changes. If it does, stop and ask the user.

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
git log --oneline -9
```

From the top, the lines must start with:
1. **"Deploy guide (8 Dec): server stays on fix/job-card-leaks"** (this guide)
2. "Deploy guide (8 Dec): move the server to…" (the first draft of this guide)
3. "Docs: website booking API hand-over file…"
4. "Website bookings in the staff app…"
5. "Website booking API for pioneeruae.com (backend)"
6. "Docs: ORBIT B2B customer sync fields…"
7. "No B2B customers created outside ORBIT…"
8. "Customers: active = open Main job card…"
9. "Deploy guide (30 Nov)…" (`73a88bf`), the commit the server ran before.

If `git pull --ff-only` refuses, or the lines differ, stop and tell the user.

## 3. Run the migration (ask the user first)

```bash
mysql -u <DB_USER> -p <DB_NAME> < car-workshop-backend/src/migrations/20261208_website_bookings.sql
```

What it does (table `appointments` only; existing rows are not changed):
- `source` can also be `website`;
- new columns `external_reference`, `branch_code`, `service_mode`
  (default `drop_off`), `pickup_emirate`, `pickup_address`, `services_json`;
- a unique key on (`workshop_id`, `external_reference`) — empty references
  never collide, so staff bookings are unaffected.

### Check the result

```sql
SELECT 'source has website' AS item, COUNT(*) AS present FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'source' AND column_type LIKE '%''website''%'
UNION ALL SELECT 'external_reference', COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'external_reference'
UNION ALL SELECT 'service_mode', COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'service_mode'
UNION ALL SELECT 'services_json', COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'appointments' AND column_name = 'services_json'
UNION ALL SELECT 'uq_appt_external_ref', COUNT(DISTINCT index_name) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'appointments' AND index_name = 'uq_appt_external_ref';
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
If it shows `❌ DATABASE MIGRATIONS MISSING`, stop and show the user.

Then, from the server:

```bash
curl -s http://localhost:<PORT>/api/v1/services
```

(`<PORT>` is the port in the log line.) It must answer
`{"success":false,"code":"UNAUTHORIZED",…}` — the API is up and asks for a key.

## 6. Quick test (with the user's real staff logins — don't create test accounts)

Everyone reloads once (Ctrl+Shift+R, or Cmd+Shift+R on a Mac). Look, then
close — don't change real records.

1. **Customers:** the Active / Inactive counts follow open Main job cards; a
   click on a customer opens the new drawer.
2. **Customers → New customer:** no B2B / company options, no primary service
   category, address or credit limit.
3. **Work orders → New:** the wizard offers no B2B customer creation (B2B
   customers are picked from the list synced from ORBIT).
4. **Appointments:** opens as before (website bookings will show a blue
   **Website** badge once the website is connected).
5. **Settings → API Keys → Generate Key:** four access levels, including
   **Website bookings**. Close without creating a key.
6. **Webhooks → Add:** the event list shows Booking, Work Order and Warranty
   events. Close without saving.

## 7. Report back to the user

The backup file name, the commit deployed (`git log --oneline -1`), the step 3
check (all = 1), the `Database schema up to date` line, the curl answer, and the
quick-test results.

## 8. Rollback (if something goes wrong)

Put the old code back by checking out the previous commit (this leaves the
clone "detached" at `73a88bf`; that is fine for a rollback), rebuild and restart:

```bash
git checkout 73a88bf
cd car-workshop-frontend && npm run build && sudo cp -r dist/. /var/www/car-workshop/frontend/ && cd ..
pm2 restart car-workshop-backend
```

To return to the update later: `git checkout fix/job-card-leaks`, rebuild and
restart the same way. Don't reset or force-push the branch on the server.

The migration only adds an enum value, columns and a key that the previous
version ignores — leave it.

---

## After the deploy — connecting pioneeruae.com (Pioneer, not the deploy assistant)

1. Confirm HTTPS works on `https://workshop.pioneeruae.com` and HTTP redirects
   to it. Only then create the production key.
2. Settings → API Keys: create a **Website bookings** key per environment and
   send it to the website team over a secure channel (it is shown once).
3. Webhooks: add the website's HTTPS URL with the four Booking events plus
   `work_order.ready_for_collection` and `work_order.closed`; send the signing
   secret the same way.
4. Customer e-mails need SMTP set in `.env` (`SMTP_HOST` etc.); without it
   bookings still work and nothing is e-mailed.
5. Send the website team `docs/Pioneer-Website-Booking-API.md`.

Online-booking defaults: bookings stay pending until an advisor confirms; only
Abu Dhabi is bookable online; pick-up allowed, no fee; at least 60 minutes and
at most 60 days ahead. To change them, ask the developer.
