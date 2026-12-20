import { NextRequest } from 'next/server'
import type Stripe from 'stripe'
import { stripe, stripeLivemode } from '@/lib/stripe'
import { syncCheckoutSession, syncDispute, syncRefunds } from '@/lib/payments/stripe-sync'
import { createServiceClient } from '@/lib/supabase/server'

// Stripe signs the raw body: it is read as text and never parsed first.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// A handler makes a few Stripe calls, a database call and an email. Bounded
// well inside the five minutes after which `claim_webhook_event` assumes an
// attempt has died, so a handler that is merely slow can never have its event
// taken off it by a concurrent retry.
export const maxDuration = 30

// Logging rule for this file: IDs, types and statuses only. Never a whole
// Stripe object, never a name, email or card detail.

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function intentId(intent: string | Stripe.PaymentIntent | null | undefined): string | null {
  if (!intent) return null
  return typeof intent === 'string' ? intent : intent.id
}

type Outcome = 'processed' | 'ignored'

/** Refunds for this intent, all of them, mirrored into the ledger. */
async function refundsFor(
  intent: string | Stripe.PaymentIntent | null | undefined,
  ref: string
): Promise<Outcome> {
  const id = intentId(intent)
  if (!id) {
    console.error('[Stripe webhook] refund event has no payment intent', { object: ref })
    return 'ignored'
  }
  return (await syncRefunds(id)) ? 'processed' : 'ignored'
}

/**
 * Routes one verified event. Throwing means "Stripe should send it again".
 *
 * Every Checkout event goes through the same syncCheckoutSession, which
 * re-fetches the session and lets its state decide. Events can arrive late, out
 * of order or twice, and still land the payment in the same place.
 */
async function handleEvent(event: Stripe.Event): Promise<Outcome> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired':
      // Null: not one of ours (no payment_id), recorded as ignored.
      return (await syncCheckoutSession(event.data.object.id)) ? 'processed' : 'ignored'

    // A refund made here or in the Stripe dashboard, and its later outcome.
    case 'charge.refunded':
      return refundsFor(event.data.object.payment_intent, event.data.object.id)
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
    case 'charge.refund.updated':
      return refundsFor(event.data.object.payment_intent, event.data.object.id)

    case 'charge.dispute.created':
      return (await syncDispute(event.data.object, 'created')) ? 'processed' : 'ignored'
    case 'charge.dispute.closed':
      return (await syncDispute(event.data.object, 'closed')) ? 'processed' : 'ignored'

    case 'payment_intent.payment_failed': {
      // Nothing to record: Checkout lets the member try another card, and the
      // session's own expiry releases the payment if they give up. Logged
      // because a declined card is what a treasurer gets asked about.
      const intent = event.data.object
      console.warn('[Stripe webhook] payment attempt failed', {
        intent: intent.id,
        code: intent.last_payment_error?.code ?? null,
      })
      return 'ignored'
    }
    default:
      return 'ignored'
  }
}

export async function POST(request: NextRequest) {
  const body = await request.text()
  const sig = request.headers.get('stripe-signature')
  if (!sig) return Response.json({ error: 'Missing signature' }, { status: 400 })

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.error('[Stripe webhook] STRIPE_WEBHOOK_SECRET not set')
    return Response.json({ error: 'Webhook secret not configured' }, { status: 500 })
  }

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, sig, webhookSecret)
  } catch (err) {
    console.error('[Stripe webhook] verification failed', { error: errorMessage(err) })
    return Response.json({ error: 'Invalid signature' }, { status: 400 })
  }

  // A test event reaching production, or a live one reaching a preview, is a
  // misconfigured endpoint. Refused before it is recorded or acted on.
  if (stripeLivemode !== null && event.livemode !== stripeLivemode) {
    console.error('[Stripe webhook] livemode mismatch', {
      event: event.id,
      type: event.type,
      livemode: event.livemode,
    })
    return Response.json({ error: 'Wrong Stripe mode for this environment' }, { status: 400 })
  }

  const service = createServiceClient()

  // Claimed before any work, for every event type. Losing the claim means this
  // delivery is a replay of something already finished, or a second copy
  // racing the first.
  const { data: claimed, error: claimError } = await service.rpc('claim_webhook_event', {
    p_event_id: event.id,
    p_type: event.type,
    p_livemode: event.livemode,
  })
  if (claimError) {
    // The guard itself is unavailable. Processing anyway would be processing
    // unguarded, so hand it back and let Stripe retry.
    console.error('[Stripe webhook] could not claim event', {
      event: event.id,
      error: claimError.message,
    })
    return Response.json({ error: 'Could not claim event' }, { status: 500 })
  }
  if (!claimed) return Response.json({ received: true, duplicate: true })

  let outcome: Outcome
  try {
    outcome = await handleEvent(event)
  } catch (e) {
    const message = errorMessage(e)
    console.error('[Stripe webhook] handler failed', {
      event: event.id,
      type: event.type,
      error: message,
    })
    // Records the error and the attempt, and leaves processed_at null, so
    // Stripe's retry can reclaim the event once this attempt has gone stale.
    await service.rpc('complete_webhook_event', { p_event_id: event.id, p_error: message })
    return Response.json({ error: 'Handler failed' }, { status: 500 })
  }

  await service.rpc('complete_webhook_event', {
    p_event_id: event.id,
    p_error: null,
    p_outcome: outcome,
  })
  return Response.json({ received: true })
}
