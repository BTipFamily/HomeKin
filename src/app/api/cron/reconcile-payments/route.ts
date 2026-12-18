import { NextRequest } from 'next/server'
import { stripe } from '@/lib/stripe'
import {
  reconcile,
  type LedgerEntry,
  type StripeCharge,
} from '@/lib/reconciliation'
import { createServiceClient } from '@/lib/supabase/server'
import { fromCents, PAID_STATUSES } from '@/lib/ledger'
import { fillStripeFee } from '@/lib/payments/stripe-sync'
import type { PaymentStatus } from '@/types/database'

export const dynamic = 'force-dynamic'

// Two Stripe list calls plus a Supabase read. Comfortably under this on a
// family-sized account, but the default 10s would be tight on the first run
// after a busy weekend.
export const maxDuration = 60

/** How far back to check. Long enough to catch a webhook outage nobody noticed. */
const WINDOW_DAYS = 30

/**
 * Extra days of Stripe history to pull in.
 *
 * The two sides are keyed on different clocks — `paid_at` in the ledger, the
 * charge's own creation time at Stripe — and a delayed bank debit puts days
 * between them. Without the overlap a payment that straddles the cutoff would
 * be reported as missing from Stripe every night until it aged out.
 */
const OVERLAP_DAYS = 3

/** Enough for any family reunion; a bound rather than an expectation. */
const MAX_CHARGES = 1000

/** Missing Stripe fees filled in per run: one Stripe read each. */
const MAX_FEE_FILLS = 50

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
}

/**
 * Checks that the ledger and Stripe still tell the same story.
 *
 * Driven by Vercel Cron (see vercel.json), behind the same `CRON_SECRET` as the
 * reminder job — this one reads every card payment the family has taken, which
 * is not a URL to leave open.
 *
 * The webhook is the only writer of a card payment, so nothing else would ever
 * notice an event Stripe failed to deliver, a handler that threw, or a refund
 * issued from the Stripe dashboard. This is the check that does. It reports and
 * never repairs: a second thing writing money is the bug the payments ledger
 * exists to prevent, and a job that quietly invents a payment to make the
 * numbers agree is worse than one that says they do not.
 *
 * One narrow exception: a card payment recorded without Stripe's fee gets the
 * fee filled in. That is Stripe's figure about money already taken; it moves no
 * status, no amount and nobody's balance.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    console.error('[Reconcile] CRON_SECRET is not set; refusing to run')
    return Response.json({ error: 'Not configured' }, { status: 500 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const since = daysAgo(WINDOW_DAYS)
  const service = createServiceClient()

  // Card and bank payments that count as money in. Manual payments have no
  // counterpart at Stripe, and a checkout still open or a bank debit still
  // clearing is not money yet.
  const { data: rows, error } = await service
    .from('payments')
    .select(
      'id, status, amount_cents, stripe_payment_intent_id, stripe_fee_cents, refunds(amount_cents, status)'
    )
    .in('method', ['stripe_card', 'stripe_ach'])
    .in('status', PAID_STATUSES)
    .gte('paid_at', since.toISOString())

  if (error) {
    console.error('[Reconcile] Failed to load payments:', error.message)
    return Response.json({ error: 'Failed to load payments' }, { status: 500 })
  }

  type Row = {
    id: string
    status: PaymentStatus
    amount_cents: number
    stripe_payment_intent_id: string | null
    stripe_fee_cents: number | null
    refunds: { amount_cents: number; status: string }[] | null
  }
  // One entry for the payment and one negative entry per refund that went
  // through, the shape reconcile() nets per intent.
  const ledger: LedgerEntry[] = ((rows ?? []) as Row[]).flatMap((row) => [
    {
      paymentId: row.id,
      paymentIntentId: row.stripe_payment_intent_id,
      amount: fromCents(row.amount_cents),
    },
    ...(row.refunds ?? [])
      .filter((r) => r.status === 'succeeded')
      .map((r) => ({
        paymentId: row.id,
        paymentIntentId: row.stripe_payment_intent_id,
        amount: -fromCents(r.amount_cents),
      })),
  ])

  const charges: StripeCharge[] = []
  try {
    for await (const charge of stripe.charges.list({
      created: { gte: Math.floor(daysAgo(WINDOW_DAYS + OVERLAP_DAYS).getTime() / 1000) },
      limit: 100,
    })) {
      charges.push({
        chargeId: charge.id,
        paymentIntentId:
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : (charge.payment_intent?.id ?? null),
        status: charge.status,
        amountCapturedCents: charge.amount_captured,
        amountRefundedCents: charge.amount_refunded,
        // payment_id since migration 040; balance_id on charges taken before it.
        attributed: Boolean(charge.metadata?.payment_id || charge.metadata?.balance_id),
      })
      if (charges.length >= MAX_CHARGES) {
        console.warn(`[Reconcile] Stopped at ${MAX_CHARGES} charges; window may be incomplete.`)
        break
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Unknown error'
    console.error('[Reconcile] Failed to list charges:', message)
    return Response.json({ error: 'Failed to list charges' }, { status: 500 })
  }

  const report = reconcile({ ledger, charges })

  // Fees Stripe had not served yet when the payment was synced.
  let feesFilled = 0
  const missingFees = ((rows ?? []) as Row[])
    .filter((row) => row.stripe_fee_cents === null && row.stripe_payment_intent_id)
    .slice(0, MAX_FEE_FILLS)
  for (const row of missingFees) {
    if (await fillStripeFee(row)) feesFilled += 1
  }

  // Loud on purpose. Nobody watches this endpoint's response body, so the log
  // is the alert — one line per divergence, each naming the intent somebody
  // would have to look up in the Stripe dashboard.
  for (const divergence of report.divergences) {
    console.error(`[Reconcile] ${divergence.kind} ${divergence.paymentIntentId}: ${divergence.detail}`)
  }

  return Response.json({
    ranAt: new Date().toISOString(),
    windowDays: WINDOW_DAYS,
    feesFilled,
    ...report,
  })
}
