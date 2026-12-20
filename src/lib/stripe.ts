import 'server-only'
import Stripe from 'stripe'
import { stripeKeyMode, stripeKeyProblem } from '@/lib/payments/config'

// Blank counts as unset: `STRIPE_SECRET_KEY=` in an env file is an empty string.
const key = process.env.STRIPE_SECRET_KEY?.trim() || undefined

// Fail fast: a live key on a preview or laptop, or a test key in production, is
// refused when this module first loads, before any money can move the wrong way.
const problem = stripeKeyProblem(key, process.env.VERCEL_ENV)
if (problem) throw new Error(`[Stripe] ${problem}`)

/**
 * The one Stripe client. Server only: 'server-only' makes importing this from a
 * client component a build error. The API version is pinned so a Stripe-side
 * default change cannot alter field shapes under us.
 */
export const stripe = new Stripe(key ?? 'sk_test_placeholder', {
  apiVersion: '2026-06-24.dahlia',
})

/** Whether this deployment talks to live Stripe. Null when no key is set. */
export const stripeLivemode: boolean | null =
  stripeKeyMode(key) === null ? null : stripeKeyMode(key) === 'live'
