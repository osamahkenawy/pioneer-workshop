# Website booking API — pioneeruae.com → Pioneer Workshop

Status: **DRAFT — the booking endpoints (/services, /branches, /availability, /bookings) are not built yet; only /enquiries exists today.** Part A is the contract for the pioneeruae.com developers. Part B is the internal build plan; it needs Sam's go, and the migration needs a separate OK.

Written 8 Dec 2026, from the workshop code and a read of the live pioneeruae.com booking page.

---

## What the website does today (read from pioneeruae.com, 8 Dec 2026)

- `/booking` is a four-step form:
  1. Car: make, model, year, fuel, optional plate.
  2. Where: "I'll bring it to a branch" (Abu Dhabi, Dubai, Sharjah or Al Ain) or "Pick up & drop off" (emirate plus address).
  3. When: Monday to Saturday, the next 21 days, hourly 08:00–17:00. These slots are fixed in the website's code and do not come from the workshop.
  4. Details: name, mobile (normalised to +971…), optional e-mail, parts accepted (genuine / after_market / used), notes, a consent checkbox and a hidden spam field.

  The cart holds services from a menu of 15 categories, with packages inside each category.
- On submit, the **browser** posts to `https://workshop.pioneeruae.com/api/public/enquiries` with a reference like `WEB-XXXX-XXXXX`. Several fields are only sent as text inside `notes`: the time, the branch or pick-up address and the services. The workshop therefore receives an **enquiry with a preferred date, not a booking**:
  - the time slot is not reserved
  - no capacity check is made
  - the customer cannot check, move or cancel the booking
- The site is a Next.js app whose settings are public (`NEXT_PUBLIC_WORKSHOP_API`). Anything it calls from the browser is visible to every visitor, which is why Part A puts the API key on the **website's server** (see A.1).

---

## What happens after a customer books

### Today (the website's current form, live now)
1. The website shows "Booking request received" with an enquiry number. **Nothing is sent to the customer** (no e-mail, SMS or WhatsApp).
2. In the workshop system, straight away:
   - An **enquiry** is saved, marked as coming from the website.
   - The customer is found by mobile, then by e-mail. If there is no match, a new External · Walk-in customer is created. If a plate was given, the car is matched or added.
   - A **work order** opens straight away, marked "Received via Website", and the default Service Advisor is assigned.
   - All Service Advisors get an in-app notification, and a "Call back" task is created, due within 2 hours.
3. The advisor reads the time, branch, pick-up address and services from the notes text, calls the customer and enters the booking in Appointments by hand. **The slot was never reserved,** so it may already be taken.

### With this booking API (once built)
1. **On the website:** the customer picks a time from live availability (`GET /availability`), so only free slots are offered. If the slot fills up meanwhile, the website shows other times (`409 SLOT_UNAVAILABLE`).
2. **On Book (`POST /bookings`), the workshop system does all of this in one step:**
   - saves the enquiry, and finds or creates the customer and the car, as today
   - **reserves the slot** in Appointments as `pending`, with the branch or pick-up address, services and parts preference in proper fields
   - opens the work order ("Received via Website")
   - notifies the advisors, with a **"Confirm website booking"** task
   - e-mails the customer "Booking received" with a live status link
3. **The website** shows the booking number, the work order number and the status link.
4. **The Service Advisor** confirms the booking in Appointments, or moves or cancels it. The customer is told, and the website receives a webhook (`appointment.confirmed`, `rescheduled` or `cancelled`), so its "my booking" page stays current.
5. **Before the visit,** the customer can move or cancel the booking from the website (`/reschedule`, `/cancel`). It stays in step with the workshop.
6. **On the day,** reception checks the car in on the same work order (`appointment.checked_in`):
   - **External customer:** the physical inspection with the customer comes first, then the main job card.
   - **Internal customer:** the main job card opens straight away.

   Then the normal flow follows: estimate → customer approval → work → QC → invoice → gate pass.
7. **While the job runs,** the website receives `work_order.ready_for_collection` when the car is ready, then `work_order.closed`. The customer can follow every step on the status link.
8. **No-show:** the advisor marks it, the website is told (`appointment.cancelled` with status `no_show`), and the unstarted work order is closed.


### Two choices still open (for Pioneer)
- **Pending or auto-confirm:** should a website booking stay `pending` until a Service Advisor confirms it (recommended; matches today's process), or be confirmed automatically when capacity allows?
- **Which branches:** the system runs one workshop today, but the website lists Abu Dhabi, Dubai, Sharjah and Al Ain. Which can be booked online now, and should they share one capacity pool?

---

# Part A — API specification (for the pioneeruae.com developers)

## A.1 Basics

| | |
|---|---|
| Base URL | `https://workshop.pioneeruae.com/api/v1` |
| Format | JSON, UTF-8. Send `Content-Type: application/json`. |
| Auth | `X-API-Key: cw_…` header (or `Authorization: Bearer cw_…`). One key per environment, issued by Pioneer. |
| Where the key lives | **Server-to-server only.** Keep the key in a server-side environment variable and call this API from a Next.js Route Handler or Server Action, never from browser code. Never put it in a `NEXT_PUBLIC_*` variable. |
| Transport | **HTTPS only.** Plain-HTTP requests are refused. |
| Time zone | All dates and times are **Asia/Dubai (UTC+4, no daylight saving)**. |
| Formats | Date `YYYY-MM-DD`. Time `HH:MM`, 24-hour. Timestamps are ISO-8601 with offset, e.g. `2026-12-14T10:00:00+04:00`. Phone is E.164, e.g. `+971501234567`. |
| Rate limit | **120 requests per minute per key**, of which **POST /bookings is 30 per minute**. Over the limit returns `429` with a `Retry-After` header in seconds. Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. |
| Idempotency | Every booking carries **your** unique `reference` (max 100 characters; your current `WEB-…` ids are fine). Sending the same `reference` again never creates a second booking: you get `200` with the existing booking and `"duplicate": true`. Retry safely on timeouts. |
| Scopes | The key is issued with `bookings:read` and `bookings:write` (plus `enquiries:write` for the contact form). |

### Response envelope

Success:
```json
{ "success": true, "data": { … } }
```

Error:
```json
{
  "success": false,
  "code": "VALIDATION_FAILED",
  "message": "Please check the booking",
  "errors": [ { "field": "customer.phone", "message": "Phone number format is invalid" } ]
}
```

### Error codes (all endpoints)

| HTTP | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The body is not JSON, or a query parameter is malformed. |
| 401 | `UNAUTHORIZED` | The key is missing or unknown. |
| 403 | `FORBIDDEN` | The key is revoked or expired, or lacks the scope. |
| 404 | `NOT_FOUND` | No booking for that `reference`. |
| 409 | `SLOT_UNAVAILABLE` | The slot filled up between your availability check and the booking. Offer the customer another time. |
| 409 | `NOT_CHANGEABLE` | The booking is checked in, completed or cancelled, so it can't be moved or cancelled. |
| 422 | `VALIDATION_FAILED` | A field is wrong; `errors[]` names each one. |
| 422 | `SERVICE_NOT_BOOKABLE` / `BRANCH_NOT_BOOKABLE` | The service or branch can't be booked online (e.g. SOS: call 80077799). |
| 429 | `RATE_LIMITED` | Too many requests; wait `Retry-After` seconds. |
| 500 | `SERVER_ERROR` | Our fault. Retry with the **same** `reference`. |

---

## A.2 `GET /services` — service catalogue

The codes are the website's own category slugs, so the cart maps across directly. `slot_min` is how long the workshop reserves, and `bookable: false` means "call us".

**Response 200**
```json
{
  "success": true,
  "data": [
    { "code": "periodic-services", "name": { "en": "Periodic Services", "ar": "الخدمات الدورية" }, "slot_min": 60, "bookable": true },
    { "code": "sos-services", "name": { "en": "SOS Services", "ar": "خدمات الطوارئ" }, "slot_min": 60, "bookable": false, "note": "Call 80077799" }
  ]
}
```

| code | English | Arabic | slot_min | bookable |
|---|---|---|---|---|
| `periodic-services` | Periodic Services | الخدمات الدورية | 60 | yes |
| `sos-services` | SOS Services | خدمات الطوارئ | — | **no** (urgent: phone) |
| `body-paint-repairs` | Body & Paint Repairs | إصلاح الهيكل والطلاء | 240 | yes |
| `windshield-lights` | Windshield & Lights | الزجاج الأمامي والأضواء | 90 | yes |
| `quick-mechanical-repairs` | Quick Mechanical Repairs | الإصلاحات الميكانيكية السريعة | 120 | yes |
| `car-evaluation` | Car Evaluation | تقييم السيارة | 90 | yes |
| `suspension-steering-repairs` | Suspension & Steering Repairs | إصلاح نظام التعليق والتوجيه | 120 | yes |
| `car-care-detailing` | Car Care & Detailing | العناية بالسيارة والتلميع | 180 | yes |
| `electrical-software-services` | Electrical & Software Services | الخدمات الكهربائية والبرمجية | 90 | yes |
| `tyres-batteries` | Tyres & Batteries | الإطارات والبطاريات | 60 | yes |
| `ev-hybrid-vehicle-services` | EV & Hybrid Vehicle Services | خدمات السيارات الكهربائية والهجينة | 120 | yes |
| `accident-collision-repairs` | Accident & Collision Repairs | إصلاح الحوادث والتصادم | 480 | yes |
| `regular-maintenance` | Regular Maintenance | الصيانة المنتظمة | 60 | yes |
| `ac-services` | A/C Services | خدمات التكييف | 120 | yes |
| `engine-transmission` | Engine & Transmission | المحرك وناقل الحركة | 120 | yes |

When a cart holds several services, the slot is the **longest** of them, capped at 480 minutes. The slot lengths and Arabic names are proposals for Pioneer to confirm.

## A.3 `GET /branches`

**Response 200**
```json
{
  "success": true,
  "data": [
    { "code": "abu-dhabi", "name": { "en": "Abu Dhabi", "ar": "أبوظبي" }, "emirate": "Abu Dhabi", "bookable": true,  "pickup": true },
    { "code": "dubai",     "name": { "en": "Dubai",     "ar": "دبي" },     "emirate": "Dubai",     "bookable": false, "pickup": true },
    { "code": "sharjah",   "name": { "en": "Sharjah",   "ar": "الشارقة" }, "emirate": "Sharjah",   "bookable": false, "pickup": true },
    { "code": "al-ain",    "name": { "en": "Al Ain",    "ar": "العين" },   "emirate": "Abu Dhabi", "bookable": false, "pickup": true }
  ]
}
```

Codes match the website's branch ids. **For now one workshop runs on the system, so only the branch(es) Pioneer turns on are `bookable: true`.** The example above is a placeholder: Pioneer confirms which branches before go-live (open question 1). Show a non-bookable branch with "call 80077799" rather than hiding it.

## A.4 `GET /availability`

| Query | Type | Required | Notes |
|---|---|---|---|
| `date` | `YYYY-MM-DD` | yes | Today to 60 days ahead. |
| `service` | string | yes | One or more service codes, comma-separated, e.g. `periodic-services,ac-services`. The slot length follows from them. |
| `branch` | string | one of `branch`/`pickup` | A branch code. |
| `pickup` | `true` | one of `branch`/`pickup` | Pick-up & drop-off. Capacity is the same workshop's. |

**Response 200**
```json
{
  "success": true,
  "data": {
    "date": "2026-12-14",
    "branch": "abu-dhabi",
    "closed": false,
    "open": "08:00",
    "close": "18:00",
    "slot_min": 120,
    "slots": [
      { "time": "08:00", "available": true },
      { "time": "09:00", "available": false },
      { "time": "10:00", "available": true }
    ]
  }
}
```

- On a closed day (e.g. Sunday) the response has `"closed": true` and `"slots": []`.
- Slots that start too soon (less than 60 minutes from now) are returned as `available: false`.
- **Please drive the "When" step from this endpoint** instead of the fixed 08:00–17:00 list.
- Errors: `422` for an unknown service or branch, or a date out of range.

## A.5 `POST /bookings` — create a booking

**Body**

| Field | Type | Required | Rules / example |
|---|---|---|---|
| `reference` | string ≤100 | **yes** | Your id, unique per booking. `"WEB-MIH3K2-7QX4P"` |
| `customer.name` | string ≤200 | **yes** | `"Ahmed Al Mansoori"` |
| `customer.phone` | string | **yes** | E.164 UAE or international. `"+971501234567"` |
| `customer.email` | string | no | `"name@example.com"` |
| `customer.language` | `en` \| `ar` | no | The language for messages to the customer. Default `en`. |
| `vehicle.make` | string ≤100 | **yes** | `"Toyota"` |
| `vehicle.model` | string ≤100 | **yes** | `"Camry"` |
| `vehicle.year` | integer | no | 1950 to next year. `2022` |
| `vehicle.fuel` | enum | no | `petrol` \| `diesel` \| `hybrid` \| `plugin_hybrid` \| `electric` |
| `vehicle.plate` | string ≤30 | no | `"A 12345"`. Pass the plate's emirate in `vehicle.plate_emirate` if known. |
| `services` | array of codes | one of `services`/`notes` | `["periodic-services","ac-services"]` |
| `packages` | array of strings | no | Your package ids/titles for the record, e.g. `["acs-full"]`. They are shown to the advisor and not priced. |
| `mode` | `branch` \| `pickup` | **yes** | |
| `branch` | branch code | if `mode=branch` | `"abu-dhabi"` |
| `pickup.emirate` | one of the 7 emirates | if `mode=pickup` | `"Dubai"` |
| `pickup.address` | string ≤300 | if `mode=pickup` | `"Villa 12, Street 4, Al Barsha 2"` |
| `date` | `YYYY-MM-DD` | **yes** | Must be a date that `/availability` offered. |
| `time` | `HH:MM` | **yes** | A slot start. `"10:00"` |
| `parts_preference` | array | no | Any of `genuine`, `after_market`, `used`. |
| `notes` | string ≤2000 | one of `services`/`notes` | What the customer said. |
| `consent` | boolean | **yes, must be `true`** | The customer ticked the terms/contact box. The time of consent is recorded. |
| `source` | string ≤120 | no | Campaign or landing page, e.g. `"Website booking"`, `"Google Ads – AC offer"`. |

**Example request**
```json
{
  "reference": "WEB-MIH3K2-7QX4P",
  "customer": { "name": "Ahmed Al Mansoori", "phone": "+971501234567", "email": "name@example.com", "language": "en" },
  "vehicle": { "make": "Toyota", "model": "Camry", "year": 2022, "fuel": "petrol", "plate": "A 12345" },
  "services": ["periodic-services", "ac-services"],
  "packages": ["acs-full"],
  "mode": "branch",
  "branch": "abu-dhabi",
  "date": "2026-12-14",
  "time": "10:00",
  "parts_preference": ["genuine"],
  "notes": "Noise from the front left wheel",
  "consent": true,
  "source": "Website booking"
}
```

**Response 201** (created) — **200** with `"duplicate": true` when the `reference` was already received:
```json
{
  "success": true,
  "duplicate": false,
  "data": {
    "reference": "WEB-MIH3K2-7QX4P",
    "booking_id": 1842,
    "booking_number": "BK-20261214-1842",
    "status": "pending",
    "date": "2026-12-14",
    "time": "10:00",
    "slot_min": 120,
    "mode": "branch",
    "branch": "abu-dhabi",
    "services": ["periodic-services", "ac-services"],
    "work_order_number": "WO-20261208-4821",
    "status_url": "https://workshop.pioneeruae.com/service-status/…",
    "received_at": "2026-12-08T09:15:02+04:00"
  }
}
```

- `status` is `pending` until a Service Advisor confirms; you then get the `appointment.confirmed` webhook.
- `work_order_number` is the workshop's job reference, for the customer to quote when calling.
- `status_url` is the customer's live status page. Show it on your confirmation screen.

**Errors:** `422 VALIDATION_FAILED` (names each field), `422 SERVICE_NOT_BOOKABLE`, `422 BRANCH_NOT_BOOKABLE`, `409 SLOT_UNAVAILABLE` (show other times), `401`, `403`, `429`, `500`.

```json
{ "success": false, "code": "SLOT_UNAVAILABLE", "message": "10:00 on 14 Dec is no longer free. Please choose another time.", "next_available": ["11:00", "13:00"] }
```

## A.6 `GET /bookings/{reference}`

**Response 200**
```json
{
  "success": true,
  "data": {
    "reference": "WEB-MIH3K2-7QX4P",
    "booking_number": "BK-20261214-1842",
    "status": "confirmed",
    "date": "2026-12-14",
    "time": "10:00",
    "mode": "branch",
    "branch": "abu-dhabi",
    "services": ["periodic-services", "ac-services"],
    "work_order": { "number": "WO-20261208-4821", "status": "pending" },
    "cancel_reason": null,
    "updated_at": "2026-12-08T10:02:44+04:00"
  }
}
```

Booking `status` values:

| status | Meaning |
|---|---|
| `pending` | Received, waiting for a Service Advisor. |
| `confirmed` | The advisor confirmed the booking. |
| `checked_in` | The car has arrived. |
| `in_progress` | The work has started. |
| `completed` | The visit is finished. |
| `cancelled` | The booking was cancelled. |
| `no_show` | The customer did not arrive. |

`work_order.status` is the job's own progress (`pending`, `in_progress`, `ready_for_collection`, `completed`, …). Errors: `404 NOT_FOUND`.

## A.7 `POST /bookings/{reference}/reschedule`

Body: `{ "date": "2026-12-15", "time": "09:00" }`. Optionally also `branch`, or `mode` + `pickup` to change where.

- **200** returns the updated booking (as A.6). The status goes back to `pending` if Pioneer must re-confirm.
- `409 SLOT_UNAVAILABLE`
- `409 NOT_CHANGEABLE` (checked in, completed or cancelled)
- `422`, `404`

## A.8 `POST /bookings/{reference}/cancel`

Body: `{ "reason": "Customer cancelled on website" }` (optional, ≤500 characters).

- **200** returns `{ "status": "cancelled" }`. Repeating a cancel returns 200 again.
- `409 NOT_CHANGEABLE` once the car is checked in.
- `404`

## A.9 Webhooks — Pioneer → website

So the website hears about changes made at the workshop (confirmed by phone, moved by the advisor, car ready). Pioneer registers your HTTPS endpoint and gives you a **signing secret** once.

| Event | When |
|---|---|
| `appointment.confirmed` | A Service Advisor confirmed the booking. |
| `appointment.rescheduled` | The date, time or branch changed (by Pioneer or via the API). |
| `appointment.cancelled` | Cancelled, or marked no-show (`data.status` tells which). |
| `appointment.checked_in` | The car arrived; the job is opened. |
| `work_order.ready_for_collection` | The car is ready. Already exists. |
| `work_order.closed` | The visit is completed and released. Already exists. |

**Request we send:** `POST` to your URL with this JSON body:
```json
{
  "event": "appointment.confirmed",
  "timestamp": "2026-12-08T06:02:44.120Z",
  "tenant_id": 1,
  "data": {
    "reference": "WEB-MIH3K2-7QX4P",
    "booking_number": "BK-20261214-1842",
    "status": "confirmed",
    "date": "2026-12-14",
    "time": "10:00",
    "branch": "abu-dhabi",
    "work_order_number": "WO-20261208-4821"
  }
}
```

**Headers:**
- `X-Pioneer-Event`: the event name.
- `X-Pioneer-Timestamp`: milliseconds since the epoch.
- `X-Pioneer-Signature: sha256=<hex>`: the HMAC-SHA256 of the **raw request body** with your secret.

Verify the signature with a constant-time compare, and reject requests whose timestamp is more than 5 minutes old.

**Delivery:**
- Answer any `2xx` within 10 seconds.
- A failure is retried twice: after 5 seconds, then after 60 seconds (3 attempts in all).
- Pioneer can resend a failed delivery by hand.
- Events can arrive more than once or out of order. Use `reference` + `event` + `timestamp` to de-duplicate, and `GET /bookings/{reference}` as the source of truth.

## A.10 Fallback — `POST /enquiries` (contact-us leads, not bookings)

For "Contact us" and other messages that are not a booking. This endpoint exists today.

- **Body:**
  - `reference`
  - `customer.name` (required)
  - `customer.phone` **or** `customer.email` (one required)
  - optional: `vehicle {make, model, year, plateNumber}`, `service`, `branch`, `preferredDate` (`YYYY-MM-DD`), `notes`, `source`
- **Responses:**
  - **201** `{ data: { enquiryNumber, reference, status, workOrder: { number } | null, … } }`
  - **200** with `duplicate: true` for a repeated reference
  - **422** with `errors[]`
- `GET /enquiries/{reference}` returns its status.

The browser form endpoint the site uses today (`POST https://workshop.pioneeruae.com/api/public/enquiries`, no key) keeps working. **Move the booking page to `POST /bookings`** (through your server) once it is live.

---

# Part B — Implementation plan (internal, for Sam)

Nothing below is built. Steps 1–10 are in build order.

### B.1 How a website booking flows through the workshop (target)

1. `POST /v1/bookings` runs in **one DB transaction**:
   - Lock and insert the enquiry, with `intake_origin='api'`, `contact_method='website_form'`, `external_reference = reference`, `raw_payload`, `preferred_date`, `branch`, `parts_preference`, emirate, and make/model/year/plate.
   - Find or create the customer: `findCustomerByContact`, else a new **External · Walk-in individual** (today's `customerForEnquiry`). Find or create the vehicle with `vehicleForEnquiry`.
   - Re-run the **same capacity checks** as staff booking, inside the transaction so two requests can't take the last place:
     - `capacityProblem` (bay)
     - `bookingCapacityCheck` (labour / technician / opening hours)
   - Insert the `appointments` row: `source='website'`, `status='pending'`, `enquiry_id`, `external_reference`, `service_mode`, pickup fields, `service_category` from the service mapping, and `slot_duration_min` = the longest service.
2. After commit, do what an enquiry does today:
   - `openEnquiryWorkOrder` (work order "Received via Website", default advisor, Service Advisors notified) and link `appointments.work_order_id`.
   - A **"Confirm website booking"** task replaces the generic call-back task.
   - Send the customer confirmation (B.5).
3. Staff confirm, move, cancel or check in from the existing Appointments page. Each of those routes then dispatches the matching webhook. Check-in already opens or reuses the enquiry's work order.
4. API cancel:
   - Set appointment `cancelled` with the reason.
   - Close the enquiry's **unstarted** work order (`closeEnquiryWorkOrder` / `cancelUnstartedWorkOrder`).
   - Set the enquiry to `lost` (reason `timing`, note "Cancelled by customer on website").

### B.2 Steps

| # | Step | Est. |
|---|---|---|
| 1 | **Migration (needs your OK):** see B.3 | 0.5 d |
| 2 | `lib/website-bookings.js`: service catalogue (codes → `service_category`, slot length, en/ar names, bookable), branch list + `bookable` flag in workshop settings, status mapping, phone normalisation | 0.5 d |
| 3 | Routes in `routes/api-v1.js`: `GET /services`, `GET /branches`, `GET /availability` (wraps `availableSlots`, adds the 60-minute lead time and multi-service length), `POST /bookings`, `GET /bookings/:reference`, `POST /bookings/:reference/reschedule`, `POST /bookings/:reference/cancel`. The capacity code is moved out of `routes/appointments.js` into a shared lib so staff and API use one copy. | 1.5 d |
| 4 | Scopes `bookings:read` and `bookings:write`. Add them to **both** permission lists (`middleware/api-key-auth.js` and `routes/integrations.js`, which are duplicated today) and add a "Website bookings" choice on the API Keys page. | 0.25 d |
| 5 | Per-key rate limiter on `/api/v1` (120/min; 30/min on POST /bookings), keyed by `req.apiKeyId`, with `standardHeaders` | 0.25 d |
| 6 | Webhooks: add the `appointment.*` events to the event list, dispatch from appointments PUT, status and check-in and from the v1 routes, and put `reference` + `booking_number` in the payload. Reuses the existing dispatcher (HMAC signature, 3 attempts, delivery log). | 0.5 d |
| 7 | Customer confirmation (see B.5) | 0.5 d |
| 8 | Staff UI: a "Website" source badge, a pick-up address line and service list on the booking, a "Confirm" quick action, and the new task type | 0.5 d |
| 9 | Docs: add `/v1/enquiries` + `/v1/bookings*` to `swagger.yaml`, and rewrite `GET /api/v1/docs` (it still lists old delivery fields for POST /work_orders) | 0.5 d |
| 10 | Tests (B.6) | 0.5–1 d |

**Total: about 5–6 working days.**

### B.3 Migration (needs your OK before it runs)

```sql
ALTER TABLE appointments
  MODIFY source ENUM('call_centre','self_service','walk_in','app','website') NOT NULL DEFAULT 'call_centre',
  ADD COLUMN external_reference VARCHAR(100) NULL AFTER estimate_id,
  ADD COLUMN branch_code VARCHAR(40) NULL AFTER service_bay_id,
  ADD COLUMN service_mode ENUM('drop_off','pickup') NOT NULL DEFAULT 'drop_off' AFTER branch_code,
  ADD COLUMN pickup_emirate VARCHAR(30) NULL AFTER service_mode,
  ADD COLUMN pickup_address VARCHAR(300) NULL AFTER pickup_emirate,
  ADD COLUMN services_json JSON NULL AFTER service_category,
  ADD UNIQUE KEY uq_appt_external_ref (workshop_id, external_reference);
```

Notes:
- NULL references don't collide, so staff bookings are unaffected.
- Consent and the full payload stay in `enquiries.raw_payload`, so no extra column is needed.
- The scopes are data, not a migration: existing keys keep their scopes, and a new "website" key gets the booking scopes.

### B.4 Security notes
- **TLS:** the HTTPS block in the server's nginx config is commented out in the repo. Confirm a certificate is live on workshop.pioneeruae.com, and redirect HTTP → HTTPS, **before** issuing a key.
- Keys are stored hashed (SHA-256), are per workshop, can expire and can be revoked or regenerated on the API Keys page. Issue a separate key for staging and production.
- The key stays on the website's server (A.1). If their hosting cannot run server code, the alternative is a keyless `POST /api/public/bookings`, guarded like today's public enquiry form (origin allow-list, per-IP limit, spam field). It is weaker, so only do it if needed.
- CORS on `/api/v1` stays limited to the app's own address, so browser calls are refused by design.

### B.5 Customer confirmation — what exists today
- **E-mail:** `sendEmail` / `sendNotificationEmail` exist and are already used for work-order status e-mails. A "Booking received / confirmed / moved / cancelled" template with the status link is the quickest option, but only reaches customers who gave an e-mail (it is optional on the site).
- **SMS:** `lib/sms.js` `sendSMS` exists. Whether a provider is configured in production needs checking.
- **WhatsApp:** the Meta connector is still in sandbox in the integrations hub, so it is not usable for customers yet.
- **Suggestion:** e-mail now, SMS if a provider is live, WhatsApp later. The website also shows its own confirmation screen with the booking number and status link.

### B.6 Test plan (no real writes)
- Unit tests for validation, service/branch mapping, the status map and webhook payloads.
- Run the route tests against a transaction that is **rolled back** after each case (as was done for the customer INSERTs):
  - create
  - duplicate reference returns 200
  - slot full returns 409
  - closed day returns no slots
  - reschedule, and reschedule into a full slot
  - cancel, repeated cancel, and cancel after check-in returns 409
  - pick-up without an address returns 422
  - an SOS service returns 422
- Race test: two parallel POSTs for the last place give one 201 and one 409.
- Webhook test against a local HTTP receiver: check the signature and the retry timing.
- Rate-limit test: the 31st POST in a minute returns 429.
- Staff UI: walk through the Appointments page with the mocked fetch: a website booking shows its source, pick-up address and services, and Confirm fires the webhook.
- **Never** run the scripts in `scripts/qa` or `scripts/demo`.

### B.7 Open questions

**For Sam / Pioneer**
1. **Branches:** the system is one workshop (Pioneer Car Service Center). Which of Abu Dhabi, Dubai, Sharjah and Al Ain should be bookable online now? Should they share one capacity pool, or should we model branches first?
2. **Auto-confirm:** stay `pending` until an advisor confirms (recommended; matches today's process), or confirm automatically when capacity allows?
3. **Pick-up & drop-off:** who handles it (driver team, recovery partner)? Does it use the same workshop capacity? Is there a fee, or areas that are not served?
4. Slot lengths per service (table in A.2), the 60-minute lead time and the 60-day window: OK?
5. Is workshop.pioneeruae.com the live production system? The handover note calls that server "staging".
6. Confirmation channel: e-mail only for now, or is an SMS provider live?

**For the website team**
7. Can your hosting run server-side code (Next.js Route Handlers / Server Actions) so the key stays off the browser?
8. Your webhook endpoint URL (HTTPS), for staging and production.
9. Will you switch the "When" step to `GET /availability` and show `SLOT_UNAVAILABLE` alternatives?
10. Should package-level selections (e.g. `acs-full`) be priced by the workshop later, or stay as information only?
