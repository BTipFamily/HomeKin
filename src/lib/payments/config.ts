// Payment settings and the checks around them, kept free of the Stripe client
// and of 'server-only' so they can be tested directly.

/** Which Stripe mode a secret or restricted key belongs to. Null when unset or unrecognised. */
export function stripeKeyMode(key: string | undefined): 'live' | 'test' | null {
  if (!key) return null
  if (/^(sk|rk)_live_/.test(key)) return 'live'
  if (/^(sk|rk)_test_/.test(key)) return 'test'
  return null
}

/**
 * Refuses a live key outside production and a test key in production.
 *
 * Returns the reason rather than throwing so the caller decides when; the
 * Stripe module throws it at load. An unset key passes: local development and
 * `next build` run without one, and every Stripe call then fails loudly anyway.
 */
export function stripeKeyProblem(
  key: string | undefined,
  vercelEnv: string | undefined
): string | null {
  const mode = stripeKeyMode(key)
  if (!mode) return null
  const production = vercelEnv === 'production'
  if (mode === 'live' && !production) {
    return 'A live Stripe key is configured outside production. Use a test key here.'
  }
  if (mode === 'test' && production) {
    return 'A test Stripe key is configured in production. Use the live restricted key.'
  }
  return null
}

/** The largest single payment, in cents. PAYMENTS_MAX_AMOUNT_CENTS, default $2,000. */
export function maxPaymentCents(raw = process.env.PAYMENTS_MAX_AMOUNT_CENTS): number {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : 200_000
}

/** ACH bank debit at Checkout. Off unless PAYMENTS_ACH_ENABLED is exactly 'true'. */
export function achEnabled(raw = process.env.PAYMENTS_ACH_ENABLED): boolean {
  return raw === 'true'
}

/** At most this many new checkouts per member in CHECKOUT_RATE_WINDOW_MS. */
export const CHECKOUT_RATE_LIMIT = 5
export const CHECKOUT_RATE_WINDOW_MS = 10 * 60 * 1000

/**
 * Whether a state-changing request came from this app.
 *
 * Accepts the configured app origin (NEXT_PUBLIC_APP_URL) or the request's own
 * host. The second keeps Vercel preview deployments working, whose URLs differ
 * from the configured one. Either way a page on another site cannot pass:
 * browsers always send their own Origin on a cross-site POST.
 */
export function originAllowed(
  origin: string | null,
  appUrl: string | undefined,
  requestHost: string | null
): boolean {
  if (!origin) return false
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (appUrl) {
    try {
      if (parsed.origin === new URL(appUrl).origin) return true
    } catch {
      // A malformed NEXT_PUBLIC_APP_URL falls through to the host check.
    }
  }
  return requestHost !== null && parsed.host === requestHost
}

/**
 * Where Stripe sends the member after paying. Built by concatenation because
 * Stripe substitutes the literal {CHECKOUT_SESSION_ID}, which URL or
 * URLSearchParams would percent-encode into something Stripe no longer sees.
 */
export function checkoutReturnUrl(origin: string, reunionId: string): string {
  return `${origin}/reunion/${reunionId}/payments/return?session_id={CHECKOUT_SESSION_ID}`
}

/**
 * Where Stripe sends the member who backs out. Carries our own payment id so
 * the balance page can release that reservation at once instead of when the
 * session expires. Never used to mark anything paid.
 */
export function checkoutCancelUrl(origin: string, reunionId: string, paymentId: string): string {
  return `${origin}/reunion/${reunionId}/payments?canceled=${encodeURIComponent(paymentId)}`
}
