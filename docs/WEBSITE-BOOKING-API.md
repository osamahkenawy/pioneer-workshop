# Website booking API — pioneeruae.com → Pioneer Workshop

Status: **BUILT on branch `feature/customers-orbit-website-booking`, NOT deployed.** The migration `20261208_website_bookings.sql` is applied to the local DB only. Part A is the contract, word for word the same as the external hand-over file `docs/Pioneer-Website-Booking-API.md` (that file is what goes to the pioneeruae.com developers). Part B records what was built, how it differs from the draft, and what is left before go-live.

Written 8 Dec 2026; updated the same day after the build.

---

## What the website does today (read from pioneeruae.com, 8 Dec 2026)

- `/booking` is a four-step form:
  1. Car: make, model, year, fuel, optional plate.
  2. Where: "I'll bring it to a branch" (Abu Dhabi, Dubai, Sharjah or Al Ain) or "Pick up & drop off" (emirate plus address).
  3. When: Monday to Saturday, the next 21 days, hourly 08:00–17:00. These slots are fixed in the website's code and do not come from the workshop.
  4. Details: name, mobile (normalised to +971…), optional e-mail, parts accepted (genuine / after_market / used), notes, a consent checkbox and a hidden spam field.

  The cart holds services from a menu of 15 categories, with packages inside each category.
- On submit, the **browser** posts to `https://workshop.pioneeruae.com/api/public/enquiries` with a reference like `WEB-XXXX-XXXXX`. The time, the branch or pick-up address and the services only travel as text inside `notes`, so the workshop receives an **enquiry with a preferred date, not a booking**: no slot is reserved, no capacity check is made, and the customer cannot check, move or cancel it.
- The site is a Next.js app whose settings are public (`NEXT_PUBLIC_WORKSHOP_API`). Anything it calls from the browser is visible to every visitor, which is why the new API is called from the **website's server** with a key.

---

## What happens after a customer books (with the new API)

1. **On the website:** the customer picks a time from live availability (`GET /availability`). If the slot fills up meanwhile, the website shows the times offered in `409 SLOT_UNAVAILABLE`.
2. **On Book (`POST /bookings`)**, under the day's booking lock and the same capacity checks staff bookings pass, in one transaction:
   - the enquiry is saved (website, `intake_origin` api), and the customer and car are found or created, as today;
   - the slot is **reserved** in Appointments as `pending` (source Website) with the branch or pick-up address, services, packages and parts preference.
   Then, after the commit: the work order opens ("Received via Website", default advisor, Service Advisors notified), a high-priority **"Confirm website booking BK-…"** call-back task is raised (due in 2 hours), and the customer is e-mailed "booking received" with the status link (if they gave an e-mail and SMTP is configured).
3. **The website** shows the booking number, the work order number and the status link.
4. **The Service Advisor** sees the booking on the Appointments page with a **Website** badge, the services, packages and pick-up address, and presses **Confirm** (closes the task, e-mails the customer, sends `appointment.confirmed`). Moving or cancelling it there also e-mails the customer and sends the webhook.
5. **Before the visit** the customer can move or cancel from the website (`/reschedule`, `/cancel`). A move goes back to `pending` for re-confirmation; a cancel closes the unstarted work order, marks the lead lost (timing) and closes its tasks.
6. **On the day** reception checks the car in on the same work order (`appointment.checked_in`); the normal flow follows (physical inspection for external customers, then the main job card → estimate → approval → work → QC → invoice → gate pass).
7. **While the job runs** the website receives `work_order.ready_for_collection` and `work_order.closed`, each carrying `booking_reference`.
8. **No-show:** the advisor marks it; the website gets `appointment.cancelled` with `status: no_show`, and the unstarted work order is closed.

### Defaults built in (all changeable)
- **Pending until an advisor confirms** (no auto-confirm).
- **Branches:** only **Abu Dhabi** is bookable online; Dubai, Sharjah and Al Ain show "Call 80077799". All branches share the one workshop's capacity.
- **Pick-up & drop-off:** accepted with an emirate and an address; same capacity; no fee.
- **Slot lengths** as in the table in Part A §2; **60-minute** lead time; **60-day** window.
- **Customer messages:** e-mail when an e-mail is given (received / confirmed / moved / cancelled); SMS only if a Twilio provider is configured; no WhatsApp.

Branches, pick-up, lead time, window and the phone number are a per-workshop setting (`settings` key `website_booking`), read and changed with `GET` / `PUT /api/appointments/website-settings` (PUT: managers, audit-logged). There is no screen for it yet. Slot lengths and the service list are in code (`lib/website-bookings.js`).

---

# Part A — API specification (= docs/Pioneer-Website-Booking-API.md)

## Getting started

1. **Ask Pioneer for an API key.** Pioneer creates it on its API Keys page with the access level "Website bookings". The key looks like `cw_…`, is shown **once**, and should be sent to you over a secure channel. You get one key for staging and a separate key for production.
2. **Keep the key on your server.** Call this API from your server (for example a Next.js Route Handler or Server Action), never from browser code. Never put the key in a `NEXT_PUBLIC_*` variable or anything else that ships to the browser.
3. **Base URLs**

   | Environment | Base URL |
   |---|---|
   | Staging | Pioneer sends you the staging base URL together with the staging key. |
   | Production | `https://workshop.pioneeruae.com/api/v1` (see "Before go-live" at the end) |

4. **Webhooks (optional, recommended).** Send Pioneer your HTTPS webhook URL for each environment. Pioneer registers it and gives you a **signing secret**, shown once. See section 9.
5. **Try it:** `GET /services` with your key should return the service list.

```bash
curl -H "X-API-Key: cw_your_key" https://<base-url>/services
```

---

## 1. Basics

| | |
|---|---|
| Format | JSON, UTF-8. Send `Content-Type: application/json` with every body. |
| Auth | Header `X-API-Key: cw_…` (or `Authorization: Bearer cw_…`). |
| Transport | HTTPS only. In production the booking endpoints refuse plain HTTP with `403 HTTPS_REQUIRED`. |
| Time zone | Every date and time is **Asia/Dubai (UTC+4, no daylight saving)**. |
| Formats | Date `YYYY-MM-DD`. Time `HH:MM`, 24-hour. Timestamps are ISO-8601 with offset, e.g. `2026-12-14T10:00:00+04:00`. |
| Phone | Send the number the customer typed. UAE formats (`050…`, `9715…`, `009715…`, with spaces or dashes) are converted to `+9715…`. International numbers need a leading `+`. |
| Rate limit | **120 requests a minute per key** in total, and **30 `POST /bookings` a minute per key**. Over the limit you get `429 RATE_LIMITED` with a `Retry-After` header (seconds). Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. |
| Idempotency | Every booking carries **your** unique `reference` (up to 100 characters: letters, digits and `. _ : -`; your `WEB-…` ids are fine). Sending a `reference` that was already booked never creates a second booking: you get `200` with the stored booking and `"duplicate": true`. The repeat's body is not compared, so the first booking stands. Retry safely after a timeout or a `500`. |

### Response envelope

Success:
```json
{ "success": true, "data": { } }
```

Error:
```json
{
  "success": false,
  "code": "VALIDATION_FAILED",
  "message": "Please check the booking",
  "errors": [ { "field": "customer.phone", "message": "Phone number format is invalid (use +9715XXXXXXXX)" } ]
}
```

### Error codes

| HTTP | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | The body is not valid JSON. |
| 401 | `UNAUTHORIZED` | The key is missing or unknown. |
| 403 | `FORBIDDEN` | The key is revoked or expired, or lacks the permission. |
| 403 | `HTTPS_REQUIRED` | The call was made over plain HTTP. |
| 404 | `NOT_FOUND` | No booking for that `reference`. |
| 409 | `SLOT_UNAVAILABLE` | The time is not free (it filled up after you read availability, or the day is busy). The response gives `reason` and `next_available`; offer the customer one of those. |
| 409 | `NOT_CHANGEABLE` | The booking is checked in, finished, cancelled or a no-show, so it can no longer be moved or cancelled online. |
| 422 | `VALIDATION_FAILED` | A field is wrong. `errors[]` names each one, with a message you can show. |
| 422 | `SERVICE_NOT_BOOKABLE` | A service cannot be booked online (SOS). The message says to call 80077799. |
| 422 | `BRANCH_NOT_BOOKABLE` | That branch, or pick-up, cannot be booked online right now. The message says to call 80077799. |
| 429 | `RATE_LIMITED` | Too many requests. Wait `Retry-After` seconds. |
| 500 | `SERVER_ERROR` | Our fault. Retry with the **same** `reference`. |

---

## 2. `GET /services`

The codes are your website's category slugs. `slot_min` is how long the workshop reserves for the service. `bookable: false` means "call us".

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

When a cart holds several services, the slot is the **longest** of them (at least 60 and at most 480 minutes). Read the list from the API rather than copying this table: slot lengths can change.

## 3. `GET /branches`

**Response 200**
```json
{
  "success": true,
  "data": [
    { "code": "abu-dhabi", "name": { "en": "Abu Dhabi", "ar": "أبوظبي" }, "emirate": "Abu Dhabi", "bookable": true,  "pickup": true },
    { "code": "dubai",     "name": { "en": "Dubai",     "ar": "دبي" },     "emirate": "Dubai",     "bookable": false, "pickup": true, "note": "Call 80077799 to book at this branch" },
    { "code": "sharjah",   "name": { "en": "Sharjah",   "ar": "الشارقة" }, "emirate": "Sharjah",   "bookable": false, "pickup": true, "note": "Call 80077799 to book at this branch" },
    { "code": "al-ain",    "name": { "en": "Al Ain",    "ar": "العين" },   "emirate": "Abu Dhabi", "bookable": false, "pickup": true, "note": "Call 80077799 to book at this branch" }
  ]
}
```

- The codes match your branch ids.
- `bookable` says whether the branch takes online bookings **today**. Pioneer can turn branches on later without any change on your side, so read this list rather than hard-coding it. Show a non-bookable branch with its `note` rather than hiding it.
- `pickup: true` means pick-up & drop-off bookings are accepted (`mode: "pickup"`).

## 4. `GET /availability`

| Query | Required | Notes |
|---|---|---|
| `date` | yes | `YYYY-MM-DD`, from today up to 60 days ahead. |
| `service` | yes | One or more service codes, comma-separated, e.g. `periodic-services,ac-services`. The slot length follows from them. |
| `branch` | `branch` or `pickup` | A branch code, e.g. `abu-dhabi`. |
| `pickup` | `branch` or `pickup` | `true` for pick-up & drop-off. |

**Response 200**
```json
{
  "success": true,
  "data": {
    "date": "2026-12-14",
    "branch": "abu-dhabi",
    "pickup": false,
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

- On a closed day the response has `"closed": true` and `"slots": []`.
- Times less than 60 minutes from now come back as `available: false`.
- **Drive the "When" step from this endpoint** instead of a fixed 08:00–17:00 list. Availability is a snapshot: a time can still be taken before the customer books (`409 SLOT_UNAVAILABLE`).
- Errors: `422 VALIDATION_FAILED` (bad date, unknown service or branch, date outside the 60-day window), `422 SERVICE_NOT_BOOKABLE`, `422 BRANCH_NOT_BOOKABLE`.

## 5. `POST /bookings`

**Body**

| Field | Type | Required | Rules / example |
|---|---|---|---|
| `reference` | string ≤100 | **yes** | Your id, unique per booking. `"WEB-MIH3K2-7QX4P"` |
| `customer.name` | string ≤200 | **yes** | `"Ahmed Al Mansoori"` |
| `customer.phone` | string | **yes** | `"+971501234567"` (see Basics) |
| `customer.email` | string | no | `"name@example.com"`. The customer gets e-mails about the booking only if you send it. |
| `customer.language` | `en` \| `ar` | no | Default `en`. |
| `vehicle.make` | string | **yes** | `"Toyota"` |
| `vehicle.model` | string | **yes** | `"Camry"` |
| `vehicle.year` | integer | no | Four digits, 1950 to next year. |
| `vehicle.fuel` | enum | no | `petrol` \| `diesel` \| `hybrid` \| `plugin_hybrid` \| `electric` |
| `vehicle.plate` | string ≤30 | no | `"A 12345"` |
| `vehicle.plate_emirate` | string | no | The plate's emirate, e.g. `"Dubai"`. |
| `services` | array of codes | `services` or `notes` | `["periodic-services","ac-services"]` |
| `packages` | array of strings | no | Your package ids or titles, kept for the advisor (up to 20, 80 characters each). Not priced. |
| `mode` | `branch` \| `pickup` | **yes** | |
| `branch` | branch code | when `mode` is `branch` | `"abu-dhabi"` |
| `pickup.emirate` | one of the seven emirates | when `mode` is `pickup` | `"Dubai"` |
| `pickup.address` | string ≤300 | when `mode` is `pickup` | `"Villa 12, Street 4, Al Barsha 2"` |
| `date` | `YYYY-MM-DD` | **yes** | A date `/availability` offered. |
| `time` | `HH:MM` | **yes** | A slot start, e.g. `"10:00"`. |
| `parts_preference` | array | no | Any of `genuine`, `after_market`, `used`. |
| `notes` | string ≤2000 | `services` or `notes` | What the customer wrote. |
| `consent` | boolean | **yes, must be `true`** | The customer accepted the terms and to be contacted. The time is recorded. |
| `source` | string ≤120 | no | Campaign or page, e.g. `"Website booking"`, `"Google Ads – AC offer"`. |

**Example request**
```json
{
  "reference": "WEB-MIH3K2-7QX4P",
  "customer": { "name": "Ahmed Al Mansoori", "phone": "+971501234567", "email": "name@example.com", "language": "en" },
  "vehicle": { "make": "Toyota", "model": "Camry", "year": 2022, "fuel": "petrol", "plate": "A 12345", "plate_emirate": "Abu Dhabi" },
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

Pick-up instead of a branch:
```json
{ "mode": "pickup", "pickup": { "emirate": "Abu Dhabi", "address": "Villa 12, Street 5, Khalifa City" } }
```

**Response 201** (booked). A repeated `reference` returns **200** with `"duplicate": true` and the stored booking.
```json
{
  "success": true,
  "duplicate": false,
  "data": {
    "reference": "WEB-MIH3K2-7QX4P",
    "booking_id": 1842,
    "booking_number": "BK-20261208-1842",
    "status": "pending",
    "date": "2026-12-14",
    "time": "10:00",
    "slot_min": 120,
    "mode": "branch",
    "branch": "abu-dhabi",
    "pickup": null,
    "services": ["periodic-services", "ac-services"],
    "packages": ["acs-full"],
    "work_order": { "number": "WO-20261208-4821", "status": "pending" },
    "work_order_number": "WO-20261208-4821",
    "status_url": "https://workshop.pioneeruae.com/service-status/…",
    "cancel_reason": null,
    "received_at": "2026-12-08T09:15:02+04:00",
    "updated_at": "2026-12-08T09:15:02+04:00"
  }
}
```

- `status` is `pending` until a Pioneer Service Advisor confirms; you then receive the `appointment.confirmed` webhook.
- `booking_number` is the number to show the customer. `work_order_number` is the workshop's job reference.
- `status_url` is the customer's live status page. Show it on your confirmation screen.
- If the customer gave an e-mail, Pioneer e-mails them "booking received", and again when the booking is confirmed, moved or cancelled.
- For pick-up bookings `branch` is `null` and `pickup` holds `{ "emirate", "address" }`.

**Slot taken — 409**
```json
{
  "success": false,
  "code": "SLOT_UNAVAILABLE",
  "message": "10:00 on 2026-12-14 is not available: The workshop is fully booked for this slot. Please choose a different time.",
  "reason": "BAY_FULL",
  "next_available": [
    { "date": "2026-12-14", "time": "13:00" },
    { "date": "2026-12-15", "time": "08:00" }
  ]
}
```

`reason`, when given, is one of `BAY_FULL`, `OVER_CAPACITY`, `NO_TECHNICIAN_FREE`, `WORKSHOP_CLOSED`, `OUTSIDE_OPENING_HOURS`. `next_available` may be empty: then show the customer the day's availability again.

**Other errors:** `422 VALIDATION_FAILED` (each field named in `errors[]`), `422 SERVICE_NOT_BOOKABLE`, `422 BRANCH_NOT_BOOKABLE`, `400`, `401`, `403`, `429`, `500`. A date in the past, more than 60 days ahead, or a time less than 60 minutes from now is a `422`.

## 6. `GET /bookings/{reference}`

**Response 200**: the same `data` object as in section 5, with the current status.

| status | Meaning |
|---|---|
| `pending` | Received, waiting for a Service Advisor to confirm. |
| `confirmed` | The advisor confirmed the booking. |
| `checked_in` | The car has arrived at the workshop. |
| `in_progress` | The work has started. |
| `completed` | The visit is finished. |
| `cancelled` | The booking was cancelled (`cancel_reason` says why). |
| `no_show` | The customer did not arrive. |

`work_order.status` is the job's own progress (for example `pending`, `in_progress`, `ready_for_pickup`, `completed`). Errors: `404 NOT_FOUND`.

## 7. `POST /bookings/{reference}/reschedule`

**Body**
```json
{ "date": "2026-12-15", "time": "09:00" }
```

Optionally change where as well: `"mode": "branch", "branch": "abu-dhabi"`, or `"mode": "pickup", "pickup": { "emirate": "…", "address": "…" }`.

- **200** returns the updated booking. The status goes back to **`pending`** until Pioneer confirms the new time (you receive `appointment.confirmed` again).
- `409 SLOT_UNAVAILABLE` with `next_available`, as in section 5.
- `409 NOT_CHANGEABLE` when the booking is checked in, finished, cancelled or a no-show.
- `422 VALIDATION_FAILED`, `404 NOT_FOUND`.

## 8. `POST /bookings/{reference}/cancel`

**Body** (optional)
```json
{ "reason": "Customer cancelled on the website" }
```

- **200** returns the booking with `"status": "cancelled"` and the `cancel_reason`. Cancelling again returns 200 with the same booking.
- `409 NOT_CHANGEABLE` once the car is checked in (or the booking is finished or a no-show). The customer should call 80077799.
- `422` when `reason` is longer than 500 characters. `404 NOT_FOUND`.

## 9. Webhooks — Pioneer → website

So the website hears about changes made at the workshop: a booking confirmed by phone, moved or cancelled by an advisor, a car checked in, a car ready.

| Event | When |
|---|---|
| `appointment.confirmed` | A Service Advisor confirmed the booking. |
| `appointment.rescheduled` | The date or time changed (by Pioneer, or through this API). |
| `appointment.cancelled` | Cancelled, or marked a no-show. `data.status` says which (`cancelled` or `no_show`). |
| `appointment.checked_in` | The car arrived and the job is open. |
| `work_order.ready_for_collection` | The car is ready. |
| `work_order.closed` | The visit is completed. |

Appointment events are sent only for bookings made through this API. Tell Pioneer which events you want; we recommend all six.

**What we send:** a `POST` to your URL with a JSON body.

Appointment events:
```json
{
  "event": "appointment.confirmed",
  "timestamp": "2026-12-08T06:02:44.120Z",
  "tenant_id": 1,
  "data": {
    "reference": "WEB-MIH3K2-7QX4P",
    "booking_number": "BK-20261208-1842",
    "status": "confirmed",
    "date": "2026-12-14",
    "time": "10:00",
    "mode": "branch",
    "branch": "abu-dhabi",
    "work_order_number": "WO-20261208-4821",
    "cancel_reason": null,
    "source": "website"
  }
}
```

Work order events carry the job in `data`; for a job that came from one of your bookings, `data.booking_reference` is your `reference`.

**Headers**
- `X-Pioneer-Event`: the event name.
- `X-Pioneer-Timestamp`: when it was sent, in milliseconds since the epoch.
- `X-Pioneer-Signature`: `sha256=<hex>`, the HMAC-SHA256 of the **raw request body** with your signing secret.

Verify the signature before trusting the body (constant-time compare), and reject a timestamp more than 5 minutes old. Example (Node.js):
```js
import crypto from 'node:crypto';

function verify(rawBody, headers, secret) {
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const got = String(headers['x-pioneer-signature'] || '');
  const fresh = Math.abs(Date.now() - Number(headers['x-pioneer-timestamp'])) < 5 * 60 * 1000;
  return fresh && got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
```

**Delivery**
- Answer with any `2xx` within 10 seconds.
- A failed delivery is retried twice: after 5 seconds, then after 60 seconds (three attempts in all). Pioneer can also resend a delivery by hand.
- An event can arrive more than once or out of order. De-duplicate on `reference` + `event` + `timestamp`, and treat `GET /bookings/{reference}` as the source of truth.

## 10. `POST /enquiries` — contact-us messages (not bookings)

For "Contact us" and other messages that are not a booking. The key needs no extra permission for this.

- **Body:** `reference`, `customer.name` (required), `customer.phone` **or** `customer.email` (one is required), and optionally `vehicle { make, model, year, plateNumber }`, `service`, `branch`, `preferredDate` (`YYYY-MM-DD`), `notes`, `source`.
- **201** with the enquiry; **200** with `"duplicate": true` for a repeated `reference`; **422** with `errors[]`.
- `GET /enquiries/{reference}` returns its status.

---

## Before go-live

- **HTTPS on production.** The production base URL `https://workshop.pioneeruae.com/api/v1` goes live only once Pioneer confirms the HTTPS certificate is in place on that address. Until then, build and test against staging.
- **Keys.** Use the staging key on staging and the production key on production; never swap them. Tell Pioneer at once if a key may have leaked: it can be revoked and replaced in minutes.
- **Booking page.** Move the booking page from the old browser form (`POST https://workshop.pioneeruae.com/api/public/enquiries`) to `POST /bookings`, called from your server. The old form keeps working until you switch.
- **Checklist:** availability drives the "When" step; `409 SLOT_UNAVAILABLE` shows the offered times; the confirmation screen shows `booking_number` and `status_url`; the webhook endpoint verifies signatures; retries reuse the same `reference`.

Questions: Pioneer, 80077799.

---

# Part B — Build record (internal, for Sam)

### B.1 What was built (branch `feature/customers-orbit-website-booking`)

| Area | Files |
|---|---|
| Migration (applied locally only) | `src/migrations/20261208_website_bookings.sql`: `appointments.source` gains `website`; new columns `external_reference`, `branch_code`, `service_mode`, `pickup_emirate`, `pickup_address`, `services_json`; unique key `(workshop_id, external_reference)`. `lib/schema-check.js` checks for it at start-up. |
| Booking endpoints | `src/routes/api-v1-bookings.js` (mounted inside `routes/api-v1.js`): services, branches, availability, bookings create / get / reschedule / cancel. |
| Catalogue, settings, views, webhooks, customer messages | `src/lib/website-bookings.js` |
| Shared capacity + day lock | `src/lib/appointment-capacity.js`: `capacityProblem` (moved from `routes/appointments.js`), `slotProblem` (bays, then labour), `withBookingLock` (MySQL `GET_LOCK` per workshop and day). Staff booking and moving now take the same lock. |
| Scopes | `bookings:read`, `bookings:write` in both permission lists (`middleware/api-key-auth.js`, `routes/integrations.js`), a new **"Website bookings"** key level (bookings + enquiries + service status), and the option on the API Keys page. |
| Rate limits | `lib/rate-limits.js`: 120/min per key on all of `/api/v1`, 30/min per key on `POST /bookings`; `429 RATE_LIMITED` + `Retry-After`. |
| Webhooks | `appointment.confirmed / rescheduled / cancelled / checked_in` added to the event list and raised from the staff routes (status, move, check-in) and the API routes; work-order webhooks carry `booking_reference`. The Webhooks tab's event picker now lists the real events (it still showed old courier names). |
| Staff UI | Appointments: Website badge, branch or "We collect it" + pick-up address, service and package chips (the Confirm button already existed). API Keys: the "Website bookings" level, real scope lists, and full keys now shown as Full Access (they showed as Read and Write). EN + AR. |
| Docs | `swagger.yaml` (`/v1/services`, `/v1/branches`, `/v1/availability`, `/v1/bookings*`, `/v1/enquiries*`), `GET /api/v1/docs` rewritten (the old POST /work_orders fields were wrong), the global error handler now returns `400 BAD_REQUEST` for a body that is not JSON. |

### B.2 Differences from the draft (8 Dec, before the build)

1. `booking_number` is `BK-<date the booking was made>-<id>`, not the visit date.
2. The "Confirm website booking" task uses the existing `call_back` task type (no new type was needed); Confirm closes it.
3. Branches, pick-up, lead time, window and phone are a workshop setting reached through `GET/PUT /api/appointments/website-settings`; there is no settings screen yet.
4. Responses carry more than the draft showed: `pickup`, `packages`, `work_order {number, status}`, `status_url`, `cancel_reason`, `updated_at`; availability carries a `pickup` flag.
5. `409 SLOT_UNAVAILABLE` adds `reason` (the capacity code), and `next_available` is a list of `{date, time}` (the draft had bare times).
6. In production the booking endpoints refuse plain HTTP with `403 HTTPS_REQUIRED`.
7. A reschedule always returns the booking to `pending`.
8. A `reference` that matches an earlier enquiry sent through the old form attaches the booking to that enquiry instead of creating a second lead.
9. The duplicate check comes before validation: a repeated `reference` returns the stored booking whatever the new body says.
10. Appointment webhooks are only sent for bookings that came through the API (they carry a `reference`), not for phone or walk-in bookings.
11. Staff cancel or no-show of a **website** booking also closes its unstarted work order and its open tasks.
12. `400 BAD_REQUEST` is only for a body that is not JSON; bad query parameters are `422 VALIDATION_FAILED`.

### B.3 Tests run (8 Dec, local, nothing kept)

47 checks, all passing, run through a local Express app against the local DB inside one transaction that is rolled back at the end (the run confirms no test rows are left). Outbound calls are stubbed: fetch only reaches a fake webhook receiver; SMTP, SMS and push are switched off for the run.

- catalogue, branches, scope check (403), availability (open day, SOS 422, non-bookable branch 422, pick-up, window 422, field errors)
- create: 201 pending, BK number, enquiry (website form / api, phone normalised), work order (channel website), call-back task, vehicle plate emirate and fuel
- duplicate reference → 200 duplicate; GET; unknown → 404; pick-up booking
- a slot filled until `409 SLOT_UNAVAILABLE` (reason `BAY_FULL`, next times offered)
- reschedule (200, back to pending), bad time 422, into a full slot 409
- cancel (200; lead lost / timing; task closed), cancel again 200, reschedule after cancel 409, cancel after check-in 409, `arrived` shows as `checked_in`
- staff Confirm (task closed, website sees confirmed), staff No-show (work order cancelled, website sees no_show)
- 31st POST in a minute → 429 with `Retry-After`
- the day lock serialises two bookings on separate connections
- webhooks: confirmed, rescheduled, cancelled (and no-show as cancelled) delivered, signatures verify, a failed delivery retried after 5 s with the same body

One slip on the first run: the existing webhook code runs `CREATE TABLE IF NOT EXISTS` when it loads and on every delivery, and that implicit commit ended the test transaction early. Four test rows (one webhook endpoint, one enquiry, one appointment, one vehicle) were saved locally. They were backed up and exactly those four deleted; no real record was changed. The harness now loads modules first, ignores DDL and runs with autocommit off.

The staff screens were checked in the browser with mocked data, in English and Arabic.

### B.4 Before go-live (Pioneer's side)

1. **Deploy** the branch and run `20261208_website_bookings.sql` on the server (back up `appointments` first). The backend refuses to start without it (schema check).
2. **HTTPS:** the nginx HTTPS block is commented out in the repo. Confirm a certificate is live on workshop.pioneeruae.com and HTTP redirects to HTTPS **before** issuing the production key.
3. **Keys:** on the API Keys page create a "Website bookings" key for staging and another for production; send each over a secure channel.
4. **Webhook:** register the website's HTTPS URL on the Webhooks tab with the four Booking events plus `work_order.ready_for_collection` and `work_order.closed`; send them the signing secret.
5. **E-mail:** customer e-mails need SMTP configured on the server (`SMTP_HOST` etc.); without it the booking still works and nothing is sent.
6. **Settings:** confirm the defaults above, or change them with `PUT /api/appointments/website-settings`.
7. Send `docs/Pioneer-Website-Booking-API.md` to the website team.

### B.5 Open questions

**For Sam / Pioneer**
1. Which branches should be bookable online, and do they really share one capacity pool? (Default: Abu Dhabi only, shared.)
2. Pick-up & drop-off: who collects the car, which areas, any fee? (Default: all emirates, no fee, same capacity.)
3. Slot lengths, the 60-minute lead time and the 60-day window: OK?
4. Is workshop.pioneeruae.com the production system? The hand-over note calls that server "staging". The external file tells the website team that Pioneer sends the staging base URL with the staging key.
5. Is an SMS provider live in production?

**For the website team**
6. Can your hosting run server-side code (Next.js Route Handlers / Server Actions) so the key stays off the browser? If not, a keyless public booking endpoint with the public form's protections is possible but weaker.
7. Your webhook URLs (HTTPS) for staging and production.
8. Should package selections (e.g. `acs-full`) be priced by the workshop later, or stay as information only?
