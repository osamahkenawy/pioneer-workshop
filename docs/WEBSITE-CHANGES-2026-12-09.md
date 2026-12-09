# Pioneer website: changes from the client meeting, 9 Dec 2026

The website books through the Pioneer Workshop booking API (`POST /api/v1/bookings` and related calls). Please make these changes.

## 1. Dropdowns in alphabetical order
- Every dropdown on the website lists its options A–Z: services, branches, emirates, car makes, car models, fuel types and any others.
- Exceptions, which keep their natural order: dates, times, years, and numbers.
- A prompt such as "Select…" stays at the top. "Other" stays at the bottom.
- In Arabic, sort by the Arabic labels.

## 2. Remove the "By phone" tagline
- Remove the "By phone" tagline wherever it appears on the website.

## 3. Schedule shown vertically
- Show the schedule vertically (one item under another) instead of horizontally. This applies to the booking "When" step (days and time slots) and to any service or maintenance schedule shown on the site.
- On mobile it must read top to bottom without scrolling sideways.

## 4. No used parts for periodic maintenance
- When the booking includes `periodic-services`, don't offer "Used" as a parts preference. Show only Genuine and After-Market.
- Never send `"used"` in `parts_preference` for a booking that includes `periodic-services`.
- If the customer picked Used and then adds Periodic Services, untick Used and show a short note: "Used parts are not offered for periodic maintenance."

## 5. Verify the phone number through WhatsApp before booking
- Before the booking is submitted, send a one-time code to the customer's number by WhatsApp. The customer types it in; only a verified number can submit.
- Use a WhatsApp Business API provider for this, such as Twilio Verify (WhatsApp channel) or Meta's WhatsApp Cloud API. Pioneer doesn't send these codes.
- Rules:
  - The code is 6 digits and valid for 10 minutes.
  - At most 5 tries per code and 3 resends per number per hour.
  - A resend button becomes available after 30 seconds.
- If the number changes after verification, it must be verified again.
- Send the number in international format, e.g. `+971501234567`, exactly as verified.

## 6. Booking confirmation by WhatsApp and email
- **Email:**
  - Make the email field clearly visible on the booking form; it can stay optional.
  - If `customer.email` is sent, Pioneer emails the customer automatically: "booking received", and again when the booking is confirmed, moved or cancelled.
- **WhatsApp:** using the same provider as point 5, send WhatsApp messages from the website:
  - When the booking is made (HTTP 201): "Booking received". Include `booking_number`, date, time, branch or pick-up address, and `status_url`.
  - On the webhooks `appointment.confirmed`, `appointment.rescheduled` and `appointment.cancelled`: the matching confirmation, new time or cancellation.
  - In the customer's language (`customer.language`: `en` / `ar`).
- Subscribe to all six webhooks and verify their signatures, as described in section 9 of the API document.

## 7. The customer's name
- Always send the name exactly as the customer typed it on this booking. Don't reuse a name remembered from an earlier visit or saved in the browser.
- When a phone number is already on file under another name, the system now updates the customer to the newest name and records the change in their history.

## 8. Website customers are B2C
- Every website customer is an individual (B2C). Business and fleet accounts are handled by the workshop, not online.
- Remove any company name, TRN, "book as a business" or fleet fields from the website forms. Don't send them.

## 9. Send full vehicle details
- Send everything the customer enters:
  - `vehicle.make` and `vehicle.model` (required)
  - `vehicle.year`
  - `vehicle.fuel`
  - `vehicle.plate` and `vehicle.plate_emirate`
- Ask for the plate number and its emirate on the form. They're optional, but recommended: when a plate is sent, the car is created in the workshop system right away, and the Service Advisor can edit it there.
- Make and model come from dropdowns, sorted A–Z. Use free text only for "Other".

## 10. Prices
- Standard prices are still being confirmed with Mr. Attia. Until they're provided, keep the current price display as it is, and don't add new prices.

## Before go-live, check
- The booking can't be submitted without a WhatsApp-verified phone.
- Periodic Services never sends `used`.
- All dropdowns are A–Z.
- The schedule is vertical on desktop and mobile.
- WhatsApp and email confirmations arrive for: booking received, confirmed, rescheduled and cancelled.
- The four webhook events used for messages (`appointment.confirmed`, `appointment.rescheduled`, `appointment.cancelled`, `work_order.ready_for_collection`) reach the website and pass signature checks.
