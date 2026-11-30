# Demo workshop (local only)

A separate workshop, **Pioneer Car Service Center — Demo** (slug `pioneer-demo`),
filled with invented data for presenting the system module by module. No real
customer is in it: names are invented (Arabic and English), phones are in the
fake range +971 50 000 xxxx, e-mails are `@example.com`, VINs and plates are
generated. Workshop 1 and every other workshop are never touched.

## Build, rebuild, remove

From `car-workshop-backend/`, with the backend running (it is driven through
its API):

```bash
node scripts/demo/build-demo.mjs               # build, or rebuild from scratch (about 10 s)
node scripts/demo/build-demo.mjs --reset-only  # remove the demo workshop and all its rows
DEMO_API=http://localhost:4100/api node scripts/demo/build-demo.mjs   # another API address (default shown)
```

- Refuses to run unless `DB_HOST` in `.env` is `localhost` / `127.0.0.1`; only
  the `DB_*` keys of `.env` are read.
- Re-runnable: the demo workshop is found by its slug; its rows are deleted
  (every table with a `workshop_id`, and child tables through their parent
  ids — the table graph is read from the schema, so new tables are covered)
  and everything is built again. The workshop keeps its id.
- **Rebuild on the morning of the demo**: "today" (arrivals, clocks running,
  ready for collection, bookings) is the day the build ran. Build once: the
  customers' approvals go through the public estimate link, which allows 120
  requests per 15 minutes per address, so a second build within 15 minutes
  leaves some jobs unapproved (the build says so: wait or restart the API).
- The QA suites (`scripts/qa`) delete every row above their id baseline when
  they finish — do not run them while the demo is being built or shown.
- Finally it runs every `scripts/demo/seed-*.mjs` present (integrations hub,
  channels inbox, capacity planner…), each as
  `export default async function seed({ q, workshopId, now })`, and prints
  what each returned.

## Accounts

The usernames, the one demo password and the customer-portal login are in
`../../DEMO_ACCOUNTS.md` (next to the repo, chmod 600 — never in the repo).
The password stays the same across rebuilds; delete that file for a new one.

| Module | Log in as |
|---|---|
| Customer & Vehicle Management | `demo.advisor` |
| Appointments & Workshop Planning | `demo.advisor`, `demo.manager` |
| Vehicle Reception & Inspection | `demo.advisor` (physical), `demo.supervisor` (technical) |
| Estimation & Customer Approvals | `demo.advisor`, `demo.store` (parts pricing); customer: the portal login |
| Job Cards & Repair Execution | `demo.leader1` / `demo.leader2`, `demo.foreman` (scan station); technician app: `demo.tech1` / `demo.tech2` |
| Parts & Inventory | `demo.store` |
| Quality Control & Handover | `demo.supervisor`, `demo.advisor` |
| Billing, Warranty & Claims | `demo.manager` |
| Customer Communication & CX | `demo.manager`, `demo.advisor` |
| Reporting & Management Controls | `demo.gm`, `demo.manager` |
| Integrations & Administration | `demo.gm` |

Other users: `demo.advisor2` (second Service Advisor). Roles are workshop 1's,
copied (same slugs, menus and responsibilities).

## What is in it

- **Group and accounts**: group entities (incl. "ADNOC Group Companies (Demo)"),
  internal fleet / asset / insurance accounts and staff, external walk-ins,
  corporate fleets and insurers — about 55 customers and 115 cars.
- **Workshop**: 12 technicians in two teams under two Team Leaders, with skills
  and scan badges; 8 service bays; ~54 stock lines (each part as a Genuine and
  an After-Market SKU, some below the reorder level); supplier warranty terms;
  a price list; VAT 5 %; the supplementary-estimate fixed cost.
- **History, about three months**: ~370 closed jobs, each with its physical and
  technical inspection, estimate priced by the Store and approved, MRN, time
  booked, quality check, invoice and payment (accounts billed monthly, some
  outstanding or overdue), collection call and gate pass; enquiries (converted
  and lost), bookings, 48-hour follow-up calls, survey answers (CSAT / CES /
  NPS), complaints, warranty claims, service reminders, CRM tasks, customer
  activities, customer messages and monthly technician KPIs.
- **Today, through the API** (so the business rules hold): open enquiries and
  a lead lost on price, today's arrivals and bookings for the next 14 days, and
  ~25 jobs at every step — waiting for the physical inspection, technical
  inspection in progress, estimates waiting for the Store / sent / partly
  approved, a supplementary estimate approved with the customer's consent,
  parts waiting (with an ETA) and issued, per-job technicians with clocks
  running and one paused for parts, quality check due, a failed check
  (rework), ready for collection (call / payment / gate pass) and closed
  today. Each job's steps are moved back to plausible times of the working
  day (07:30–19:00, Fridays closed), and its numbers carry that day's date.
