# Pioneer website: Offers API (13 Dec 2026)

The offers on **pioneeruae.com/offers** are now managed by Pioneer staff in the workshop system (Customers → Website offers). Please load the offers page and each offer's detail page from this API instead of hard-coding them.

- **Base URL:** `https://workshop.pioneeruae.com/api/v1`. This is the same base URL as the booking API.
- **Auth:** the same website key: header `X-API-Key: cw_…`. The key you already have works. Call the API from your server only, never from the browser, because the key is secret.
- **Cache:** responses send `Cache-Control: public, max-age=60`. Caching up to 60 seconds is fine; staff changes appear within a minute.

## Your key

Use the key you already use for bookings: **"pioneeruae.com website (staging)"**, which starts `cw_99757ee` and ends `cb99`. No new key is needed. It has `bookings:read`, and that permission also reads offers.

Pioneer stores keys only in scrambled form, so nobody can look up the full key again. If you've lost it, ask Pioneer for a new one. A key made only for offers has the permission `offers:read`.

## Quick test

```
curl -H "X-API-Key: cw_your_key" "https://workshop.pioneeruae.com/api/v1/offers?lang=en"
```

## Offers live right now (13 Dec 2026)

These are the three offers on the website today, already set up in the system:

| Order | slug | Title | Button |
|---|---|---|---|
| 1 | `health-check` | Free 360° vehicle health check | Book: `periodic-services` |
| 2 | `summer-ac` | A/C check before the heat | Book: `ac-services` |
| 3 | `fleet` | Fleet maintenance contracts | Link: `/fleet-management` |

Their images are served from `https://workshop.pioneeruae.com/uploads/offers/…`. You can stop using the copies in the website's `/assets/img/pioneer/` for these cards.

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

## Errors

| HTTP | `code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | No key, or a wrong key |
| 403 | `FORBIDDEN` | The key was revoked |
| 403 | `INSUFFICIENT_PERMISSIONS` | The key has neither `bookings:read` nor `offers:read` |
| 403 | `HTTPS_REQUIRED` | Called over `http://` instead of `https://` |
| 404 | `OFFER_NOT_FOUND` | `GET /offers/:slug` for an offer that doesn't exist, has ended or is hidden |
| 422 | `VALIDATION_FAILED` | `POST /bookings` with an `offer` that ended or is hidden (the error is on the field `offer`) |
| 500 | `SERVER_ERROR` | Retry later. For the list, keep showing your last cached copy |

If `GET /offers` returns an empty list, show a short line such as "No offers right now". Staff have hidden or ended every offer.

## Checklist for the website

1. On the server, call `GET /offers?lang=…` in the visitor's language, and cache it for up to 60 seconds.
2. Show a card per offer, in the order returned. Hide fields that are `null`.
3. Make each detail page `/offers/<slug>` from `GET /offers/:slug`, and send a 404 for `OFFER_NOT_FOUND`.
4. Buttons: for `link`, go to `cta.url`. For `book`, open the booking form with `cta.services` ticked.
5. Send `"offer": "<slug>"` in `POST /bookings` for a booking that came from an offer. On a 422 on the field `offer`, send it again without `offer`.
6. Remove the hard-coded offers and their images from the website code.

## What stays on the website

The "Beyond one visit" section (Service Contract, Extended Warranty, Fleet Management) is not part of this API. Keep it as it is.
