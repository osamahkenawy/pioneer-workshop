# Pioneer Workshop — Website Booking API

For the pioneeruae.com developers. Version 1, 8 December 2026.

With this API the booking page on pioneeruae.com reads live free times from the workshop, books a real slot, and lets the customer check, move or cancel the booking. The workshop tells the website about changes by webhook.

---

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
