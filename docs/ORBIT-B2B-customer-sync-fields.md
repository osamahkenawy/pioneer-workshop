# ORBIT → Pioneer: B2B customer sync, fields to push

Draft, 8 Dec 2026. Local working note: not committed, nothing built yet.

## Why

Staff now add only retail (External · Walk-in) customers by hand. Business
customers (corporate, fleet, insurance and the group's internal accounts)
are meant to come from ORBIT automatically. This note lists what ORBIT has to
send for each B2B customer so the platform can create the account once and
update it on every later sync.

## What already exists in the repo

- **No ORBIT integration code yet.** HANDOVER.md §10 lists the "ORBIT API"
  under *Blocked externally*. The roadmap's ORBIT item covers pushing
  *invoices* to ORBIT (needs the API spec and credentials). The 2 Nov deploy
  note mentions three inventory tables still to be imported from ORBIT.
- **ORBIT is the Oracle system behind the September import.** The extract in
  `car-workshop-backend/scripts/oracle-migration-spec.txt` reads from Oracle
  owner `ORBENG`. 3,264 customers came from it. Each one carries its source in
  `customers.notes` as JSON: `{"src":"oracle","src_id":…,"party_code":…,"kind":…}`.
- **The source ids are not reliable keys.** For the group fleet accounts
  `src_id` is the *name* (e.g. `NAMED:AMAN TAXI. LLC`), not a code.
  `party_code` is filled on 3,067 rows. A rename in ORBIT would therefore
  create a duplicate.
- **The B2B fields on the old create form were never saved.** Trade licence,
  TRN, commercial registration, insurer and fleet-coordinator fields existed
  on the form, but the `customers` table has no columns for them.
- About **431** current customers are B2B: internal class, a business,
  corporate, fleet or insurance type, or a fleet, insurance or asset
  subcategory.

## Matching key (so a sync updates instead of duplicating)

There is **no external-id column** on `customers` today. Options:

1. **Recommended.** Add `customers.source_system` + `customers.source_id`
   with a UNIQUE key on (`workshop_id`, `source_system`, `source_id`) and
   back-fill it from `notes.party_code`. This is a small migration that
   option B of the migration spec already proposed. It needs Sam's OK.
2. Keep matching on `JSON_EXTRACT(notes,'$.party_code')`. This needs no schema
   change, but it is slow, has no uniqueness guarantee, and an edit to the
   notes breaks it.

`customers.code` (e.g. `FLT-004`) is a *display* code the fleet desk quotes.
It is indexed but **not unique**, and only 24 rows have it. Use it for
display only, not for matching.

## Customer fields

| Our field | DB column | Required? | Notes / likely ORBIT source |
|---|---|---|---|
| ORBIT customer id | *(new)* `source_id` | **Yes** (match key) | ORBIT party/customer code (`party_code` / CustCode in the Oracle extract). Must never change. |
| Name | `full_name` | **Yes** (NOT NULL; API requires it) | Registered name (CustName / PrtyName). No `<` `>`. |
| Company name | `company_name` | Recommended | Legal/trading name (WorkComp / PrtyName). Shown with "(Company)" in the CRM. |
| Phone | `phone` | **Yes** (NOT NULL; API wants 7–20 digits, unique per workshop among active customers) | Main contact number (MobilNum). **Open question:** many fleet accounts have no number (`-` today) or share one. The sync must bypass or relax the phone rules for B2B. |
| Alternate phone | `phone_alt` | No | WhatsNum or a second number. |
| Email | `email` | No | Only if it contains "@". Used for estimates and invoices. |
| Class | `customer_class` | **Yes** (`internal` / `external`) | Internal = a group company (Aman Taxi, Aman Public Transport, …). External = an outside company. ORBIT needs a flag or account group for this. |
| Subcategory | `customer_subcategory` | **Yes for internal** (`fleet`, `insurance`, `asset`, `staff`); external: `fleet` or `insurance` | From the ORBIT account type or group. |
| Type | `type` | Yes (default `individual`) | `business` / `corporate` / `fleet` / `insurance` for B2B. Kept for older screens. The class + subcategory pair is what the workflow uses. |
| Entity | `entity_id` → `customer_entities.name` | **Yes for internal** (API refuses an internal account without one when entities exist) | Which group company the account belongs to. Match on the entity *name* (unique per workshop) or add an ORBIT id to `customer_entities` as well. |
| Fleet / display code | `code` | No | e.g. `FLT-004`, if ORBIT has a short code. |
| Credit limit | `credit_limit` | No (default 0 = no limit) | Credit facility from ORBIT, if it holds one. |
| Credit used | `credit_used` | No | Better calculated here from invoices. Confirm whether ORBIT should be the master. |
| VAT exempt | `tax_exempt`, `tax_exempt_certificate` | No | Only if ORBIT holds exemption certificates. |
| **TRN (VAT no.)** | *none today* | Needed for B2B tax invoices | **Missing column.** Needed for UAE tax invoices to companies. |
| Trade licence no. | *none today* | Probably | **Missing column.** Was on the old form but never saved. |
| Address | `address_line1`, `address_line2`, `area`, `city`, `emirate` | No | Billing address. `emirate` defaults to Dubai if empty, so send it. |
| Active | `is_active` | Yes (default 1) | An account closed or blocked in ORBIT → 0. Never delete: invoices are `ON DELETE RESTRICT` and vehicles `CASCADE`. |
| Notes | `notes` | No | Leave free for staff. Move the import JSON to the new source columns. |

## Related data

| Data | Table / columns | Needed? | Notes |
|---|---|---|---|
| Entity's Service Advisor | `customer_entities.advisor_user_id` | Set in Pioneer | Who handles that entity's jobs (auto-assigned on new work orders). This is a Pioneer user, so it stays managed here, not in ORBIT. |
| Contacts (who receives estimates and invoices) | `customer_entity_contacts`: `name`, `job_title`, `email`, `phone` | Useful | Per entity, not per customer account. Confirm whether ORBIT holds contact persons. |
| Fleet vehicles | `vehicles`: `make`!, `model`!, `year`, `plate_number`, `plate_code`, `plate_emirate`, `vin`, `engine_no`, `fleet_code`, `vehicle_type`, `color`, `fuel_type` | Optional | Only if ORBIT holds the fleet list. Match on VIN, else on plate code + number. Make arrives as a code (`TOY`) and needs a make-name map (spec §5). |
| Invoice party ≠ job customer | `work_orders.customer_id` vs `invoices.customer_id` | Note | Fleet jobs can be billed to another company (spec §6, gotcha 6). The sync must keep both accounts. |

## Open questions for the client

1. **Direction and timing.** Will ORBIT push to us (webhook or API), or do we
   pull on a schedule? How often? Does a change in Pioneer ever go back to
   ORBIT?
2. **Stable id.** Which ORBIT field is the permanent customer id? Is it the
   party code?
3. **Internal vs external.** How do we tell from ORBIT that an account is a
   group company, and which entity it belongs to?
4. **Phone.** What should happen for companies with no number or a shared
   number? Today the API rejects these.
5. **TRN and trade licence.** Does ORBIT hold them? If yes, we add the two
   columns.
6. **Credit.** Is ORBIT the master for credit limit and balance?
7. **Contacts and fleets.** Does ORBIT hold contact persons and the
   vehicle/fleet list per account?
8. **Closures.** How does ORBIT mark a closed or blocked account?
9. **Spec and credentials.** We still need the ORBIT API specification and
   test credentials (HANDOVER §10) before any of this can be built.

## Not changed by this note

The `POST /api/customers` endpoint still accepts every class and type, so a
sync job (or a manager) can create B2B accounts through it. Only the manual
*New customer* form on the Customers page was limited to retail customers.
The work order wizard still lets a manager add an internal account and the
front desk add an external fleet or insurance customer. That is still to be
decided.
