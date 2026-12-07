/**
 * rate-limits.js — Rate limiters for authentication and other abusable
 * unauthenticated endpoints
 * (renamed from driverLoginLimiter/driverOtpLimiter/driverPasswordResetLimiter)
 *
 * Keyed by IP + identifier (phone/email/username in the request body) so a
 * single IP can't lock out unrelated accounts, and a single account can't be
 * hammered from many IPs without still tripping the per-IP bucket.
 */

import rateLimit from 'express-rate-limit';

const TOO_MANY_ATTEMPTS = {
  success: false,
  message: 'Too many attempts, please try again later.',
};

function keyGenerator(req) {
  const identifier =
    req.body?.phone || req.body?.email || req.body?.username || req.body?.identifier || '';
  return `${req.ip}:${identifier}`;
}

function handler(req, res) {
  res.status(429).json(TOO_MANY_ATTEMPTS);
}

/**
 * Login attempts: 10 requests / 15 minutes per IP+identifier.
 */
export const mechanicLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/**
 * OTP send/verify: 5 requests / 10 minutes per IP+identifier.
 */
export const mechanicOtpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/**
 * Password reset: 5 requests / hour per IP+identifier.
 */
export const mechanicPasswordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});


// ── Web / customer / super-admin auth ──────────────────────────────────────
// These flows had no limiter at all: an unlimited number of credential guesses
// could be made against admin, customer and super-admin login. Same key as the
// mechanic limiters (IP + identifier) so one IP cannot lock out unrelated
// accounts, and one account cannot be hammered from many IPs unnoticed.

/** Credential submission: 10 attempts / 15 min per IP+identifier. */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/**
 * Super-admin login is stricter — it is a single, well-known account set with
 * platform-wide reach, and no legitimate operator needs ten tries.
 */
export const superAdminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/** Password reset / verification resend: 5 / hour per IP+identifier. */
export const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/**
 * Redeeming a link's token (set or reset a password, confirm an address):
 * 5 failed tries / hour per IP. The body carries only the token, so the
 * bucket is the IP alone, and under passwordResetLimiter every customer on
 * the workshop's Wi-Fi shared five set-password saves an hour. A token that
 * works is used up by the request, so a success is not counted: guessing
 * stays at five tries an hour, and real customers are not locked out.
 */
export const tokenRedeemLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
  skipSuccessfulRequests: true,
});

/** Account creation: 5 / hour per IP+identifier. */
export const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  handler,
});

/**
 * Provisioning and outbound-email endpoints that need no authentication:
 * trial signup, contact form, verification resend. Deliberately tight — each
 * request creates records and/or sends mail to an address the caller chose,
 * so this doubles as anti-spam for third parties.
 * Keyed by IP only: the identifier is attacker-chosen and varying it must not
 * buy a fresh bucket.
 */
export const provisioningLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});

/**
 * SR-08 — the public service-status lookup. Unauthenticated and keyed only by a
 * token in the URL, so it is the one endpoint where guessing tokens pays off.
 * New tokens are 128-bit and not worth guessing, but tokens issued before that
 * change are 48-bit and stay valid, so the endpoint is capped to make
 * enumeration impractical regardless.
 *
 * Keyed by IP only: the token is attacker-chosen, and keying on it would give
 * every guess its own fresh bucket — which is exactly the thing being limited.
 * The cap is generous enough for a customer refreshing a live job (the page
 * also polls) but far below what a scan needs.
 */
export const publicTrackingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});

/**
 * The public website enquiry form. This endpoint takes no API key — a form that
 * posts from the browser cannot hold a secret, so a key there would be a public
 * string and buy nothing. Rate limiting is therefore the primary control rather
 * than a secondary one, and it is tighter than it would otherwise be.
 *
 * Keyed by IP only: every field in the body is attacker-chosen, so keying on
 * any of them would hand each submission its own fresh bucket.
 *
 * 10 per hour is far above what a real visitor needs (a person submits once,
 * occasionally twice after a typo) and far below what filling a sales inbox
 * requires.
 */
export const publicEnquiryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});

/**
 * Online booking (routes/public-booking.js). Bookings: 10 an hour per IP, as
 * the enquiry form. Reads (services, free times): a visitor clicks through
 * a few days, so 120 per 10 minutes.
 */
export const publicBookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});
export const publicBookingReadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});

/**
 * Customer estimate approval link (GET /api/public/estimates/:token and its
 * per-line decide route).
 *
 * Used to share publicEnquiryLimiter's 10/hour. A customer spends one request
 * opening the page and one per line they approve or reject, so an estimate of
 * ten or more lines could not be finished at all — and on mobile carrier NAT
 * every customer on the same public IP shared those ten. The URL carries a
 * 192-bit random token, so guessing it is not what the limit protects against;
 * this only caps a runaway client.
 */
export const estimateApprovalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});

/**
 * The customer's inspection link (GET /api/public/inspections/:token, its
 * documents and the one-time sign route). Same shape as the estimate link: a
 * customer opens the page, its photos and signs — a handful of requests — and
 * on carrier NAT many customers share an IP. The 256-bit token is what stops
 * guessing; this only caps a runaway client.
 */
export const inspectionLinkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip,
  handler,
});
