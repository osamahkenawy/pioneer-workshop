# Pioneer website: Offers API (13 Dec 2026)

The offers on **pioneeruae.com/offers** are now managed by Pioneer staff in the workshop system (Customers → Website offers). Please load the offers page and each offer's detail page from this API instead of hard-coding them.

- **Base URL:** `https://workshop.pioneeruae.com/api/v1`. This is the same base URL as the booking API.
- **Auth:** the same website key: header `X-API-Key: cw_…`. The key you already have works. Call the API from your server only, never from the browser, because the key is secret.
- **Cache:** responses send `Cache-Control: public, max-age=60`. Caching up to 60 seconds is fine; staff changes appear within a minute.

## 1. List the offers: `GET /offers`

```
GET /api/v1/offers?lang=en
X-API-Key: cw_your_key
```

- `lang`: `en` or `ar` (optional). With a language, text fields are plain strings, and Arabic falls back to English when Arabic is blank. Without one, each text field is `{ "en": "…", "ar": "…" }`.
- Returns only offers that are switched on and within their dates. Show them **in the order returned**: staff set that order.

```json
{
  "success": true,
  "data": [
    {
      "slug": "health-check",
      "title": "Free 360° vehicle health check",
      "tag": "With any periodic service",
      "description": "Book any periodic maintenance package and get a full multi-point inspection report of your car.",
      "terms": "Valid at all Pioneer branches. Ask your service advisor for details.",
      "image_url": "https://workshop.pioneeruae.com/uploads/offers/tech-diagnostics.webp",
      "price": null,
      "cta": {
        "type": "book",
        "label": "Book this offer",
        "url": null,
        "services": ["periodic-services"]
      },
      "starts_on": null,
      "ends_on": null,
      "sort_order": 10,
      "updated_at": "2026-12-13T08:17:53+04:00"
    }
  ]
}
```

## 2. One offer: `GET /offers/:slug`

```
GET /api/v1/offers/health-check?lang=ar
```

The response has the same fields, as a single object in `data`. If the offer doesn't exist, has ended or is hidden, the API returns **404** `{ "success": false, "code": "OFFER_NOT_FOUND" }`. Show your 404 page or redirect to `/offers`.

Use `slug` for the detail page address: `/offers/<slug>`.

## Fields

| Field | Meaning | How to show it |
|---|---|---|
| `slug` | The offer's web address name | `/offers/<slug>` |
| `title` | Title | Always set |
| `tag` | Short label above the title | Hide when `null` |
| `description` | One or two sentences | Hide when `null` |
| `terms` | Small print | Hide when `null` |
| `image_url` | Full image URL (served by the workshop system) | Show a placeholder when `null` |
| `price` | `null`, or `{ amount_aed, was_aed, discount_percent, vat_included: true }` | When set, show `AED amount_aed`. If `was_aed` is set, show it crossed out, with a `-discount_percent%` badge. Prices include VAT. |
| `cta.type` | `book` or `link` | See below |
| `cta.label` | Button text | Use as given |
| `cta.url` | For `link` only: a website path (`/fleet-management`) or a full `https://` URL | The button links there |
| `cta.services` | For `book` only: service codes (same codes as `GET /services`) | Pre-select these in the booking form |
| `starts_on`, `ends_on` | `YYYY-MM-DD` or `null` | Optional: e.g. "Valid until 31 Dec 2026" when `ends_on` is set |

## 3. "Book this offer" (`cta.type = "book"`)

1. Open your booking form with the services in `cta.services` already ticked. The customer can still change them.
2. When the booking is sent, add the offer's slug to the normal `POST /bookings` body:

```json
{
  "reference": "web-123",
  "offer": "health-check",
  "services": ["periodic-services"],
  "...": "the other booking fields as today"
}
```

- `offer` is optional. Send it only when the customer came from an offer.
- If the offer ended or was hidden in the meantime, the booking is refused with **422** `VALIDATION_FAILED`, with an error on the field `offer`. Then send the booking again without `offer`, so the customer still gets their slot.
- The booking response and `GET /bookings/:reference` now include `"offer": "health-check"` (or `null`).
- Staff see the offer on the booking under Website bookings.

## What stays on the website

The "Beyond one visit" section (Service Contract, Extended Warranty, Fleet Management) is not part of this API. Keep it as it is.
