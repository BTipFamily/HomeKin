import { NextRequest } from 'next/server'
import type Stripe from 'stripe'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { appOrigin, familySlugFor } from '@/lib/statements'
import { withFamilyParam } from '@/lib/family'
import { stripe } from '@/lib/stripe'
import {
  CHECKOUT_RATE_LIMIT,
  CHECKOUT_RATE_WINDOW_MS,
  achEnabled,
  checkoutCancelUrl,
  checkoutReturnUrl,
  maxPaymentCents,
  originAllowed,
} from '@/lib/payments/config'
import { releaseOverlappingCheckouts, syncCheckoutSession } from '@/lib/payments/stripe-sync'

export const runtime = 'nodejs'

type CheckoutLine = {
  charge_id: string
  description: string
  quantity: number
  unit_amount_cents: number
  amount_cents: number
}
type StartedPayment = {
  payment_id: string
  amount_cents: number
  session_id: string | null
  expires_at: number
  reused: boolean
  lines: CheckoutLine[]
}

function fail(message: string, status: number) {
  return Response.json({ error: message }, { status })
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Stripe's answer while another request with the same idempotency key is still running. */
function isIdempotencyConflict(e: unknown): boolean {
  const err = e as { statusCode?: number; type?: string }
  return err?.statusCode === 409 || err?.type === 'StripeIdempotencyError'
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * One Stripe line per charge. Quantity and unit price come from the ledger;
 * when part of a charge is already paid, the line is just what remains.
 */
function lineItems(lines: CheckoutLine[], reunionName: string) {
  return lines.map((line) => {
    const whole = line.quantity * line.unit_amount_cents === line.amount_cents
    return {
      price_data: {
        currency: 'usd',
        product_data: {
          name: `${reunionName} — ${line.description}${whole ? '' : ' (amount remaining)'}`,
        },
        unit_amount: whole ? line.unit_amount_cents : line.amount_cents,
      },
      quantity: whole ? line.quantity : 1,
    }
  })
}

/**
 * POST { reunionId, chargeIds }: starts, or resumes, a Stripe Checkout for some
 * of the signed-in member's charges and answers { url }.
 *
 * The client names charges, never an amount. create_stripe_payment (migration
 * 040) prices them from the ledger, reserves them so two tabs cannot pay the
 * same thing twice, and hands back the same pending payment when the member
 * presses Pay again for the same charges. Nothing is marked paid here; that
 * happens only from Stripe's own word, in syncCheckoutSession.
 */
export async function POST(request: NextRequest) {
  if (
    !originAllowed(
      request.headers.get('origin'),
      process.env.NEXT_PUBLIC_APP_URL,
      request.headers.get('x-forwarded-host') ?? request.headers.get('host')
    )
  ) {
    return fail('This request did not come from HomeKin.', 403)
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return fail('Please sign in again.', 401)

  // RLS returns the caller's row in the active family only.
  const { data: member } = await supabase
    .from('members')
    .select('id, email, family_id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) return fail('We could not find your profile.', 404)

  // Only these two fields are read. Anything else the client sends, an amount
  // above all, is ignored.
  const body = (await request.json().catch(() => ({}))) as {
    reunionId?: unknown
    chargeIds?: unknown
  }
  const reunionId = typeof body.reunionId === 'string' ? body.reunionId : null
  const chargeIds = Array.isArray(body.chargeIds)
    ? [...new Set(body.chargeIds.filter((x): x is string => typeof x === 'string'))]
    : []
  if (!reunionId || chargeIds.length === 0) return fail('Choose something to pay for.', 400)

  const service = createServiceClient()

  // Every charge must be this member's, in this family and this reunion. The
  // database function checks again, under lock.
  const { data: charges } = await service
    .from('charges')
    .select('id')
    .in('id', chargeIds)
    .eq('payer_member_id', member.id)
    .eq('family_id', member.family_id)
    .eq('reunion_id', reunionId)
  if (!charges || charges.length !== chargeIds.length) {
    return fail('Those charges could not be found.', 404)
  }

  // Rate limit, counted from the ledger itself: new checkouts this member
  // started recently. Pressing Pay again for the same charges reuses the
  // existing payment and adds nothing to the count.
  const since = new Date(Date.now() - CHECKOUT_RATE_WINDOW_MS).toISOString()
  const { count: recent } = await service
    .from('payments')
    .select('id', { count: 'exact', head: true })
    .eq('payer_member_id', member.id)
    .in('method', ['stripe_card', 'stripe_ach'])
    .gte('created_at', since)
  if ((recent ?? 0) >= CHECKOUT_RATE_LIMIT) {
    return fail('Too many payment attempts. Please wait a few minutes and try again.', 429)
  }

  // A different selection from an earlier, abandoned checkout: release that
  // one first, or its reservation blocks this one until it expires.
  try {
    await releaseOverlappingCheckouts(member.id, reunionId, chargeIds)
  } catch (e) {
    console.error('[Checkout] could not release earlier checkout', {
      member: member.id,
      error: errorMessage(e),
    })
  }

  const { data: started, error } = await service.rpc('create_stripe_payment', {
    p_payer: member.id,
    p_reunion: reunionId,
    p_charge_ids: chargeIds,
    p_max_cents: maxPaymentCents(),
  })
  if (error || !started) {
    // The function's own messages are written for the member ("Card payments
    // must be at least $0.50", "Banquet is already paid or being paid").
    return fail(error?.message ?? 'Could not start the payment.', 400)
  }
  const payment = started as StartedPayment

  // A second press within the session's life: back to the same session.
  if (payment.session_id) {
    const existing = await stripe.checkout.sessions.retrieve(payment.session_id)
    if (existing.status === 'open' && existing.url) return Response.json({ url: existing.url })
    // Paid or expired at Stripe, and the webhook has not said so yet: settle
    // it now, so the next press starts fresh instead of meeting this again.
    try {
      await syncCheckoutSession(existing.id, 'system')
    } catch (e) {
      console.error('[Checkout] could not sync a closed session', {
        session: existing.id,
        error: errorMessage(e),
      })
    }
    return fail(
      existing.status === 'complete'
        ? 'That payment has already gone through. Refresh the page to see it.'
        : 'That checkout timed out. Please press Pay again.',
      409
    )
  }

  const origin = appOrigin()
  const familySlug = await familySlugFor(member.family_id as string)
  const { data: reunion } = await service
    .from('reunions')
    .select('name')
    .eq('id', reunionId)
    .single()
  const reunionName = (reunion?.name as string | undefined) ?? 'Reunion'

  const params: Stripe.Checkout.SessionCreateParams = {
    mode: 'payment',
    line_items: lineItems(payment.lines, reunionName),
    // Apple Pay and Google Pay come with 'card'.
    payment_method_types: achEnabled() ? ['card', 'us_bank_account'] : ['card'],
    // Prefills the form and is where Stripe sends its own receipt.
    customer_email: (member.email as string | null) ?? undefined,
    client_reference_id: payment.payment_id,
    expires_at: payment.expires_at,
    // The success URL keeps Stripe's literal {CHECKOUT_SESSION_ID}, so it is
    // not passed through withFamilyParam's URL parser.
    success_url: `${checkoutReturnUrl(origin, reunionId)}${familySlug ? `&f=${encodeURIComponent(familySlug)}` : ''}`,
    cancel_url: withFamilyParam(
      checkoutCancelUrl(origin, reunionId, payment.payment_id),
      familySlug
    ),
    // IDs only: no names or emails in metadata.
    metadata: { payment_id: payment.payment_id, reunion_id: reunionId },
    // On the PaymentIntent too, so charge, refund and dispute events trace back.
    payment_intent_data: { metadata: { payment_id: payment.payment_id } },
  }

  let session: Stripe.Checkout.Session | null = null
  try {
    // One session per payment however often this runs: a double click lands
    // on the same idempotency key, and Stripe hands back the same session.
    for (let attempt = 0; ; attempt++) {
      try {
        session = await stripe.checkout.sessions.create(params, {
          idempotencyKey: `checkout_${payment.payment_id}`,
        })
        break
      } catch (e) {
        if (!isIdempotencyConflict(e) || attempt >= 3) throw e
        await sleep(750)
      }
    }
  } catch (e) {
    console.error('[Checkout] could not open a session', {
      payment: payment.payment_id,
      error: errorMessage(e),
    })
    // Release the reservation now rather than in five minutes, but only from
    // the request that created the payment. A reused one belongs to a request
    // that may yet succeed.
    if (!payment.reused) {
      await service.rpc('sync_stripe_payment', {
        p_payment: payment.payment_id,
        p_to: 'failed',
        p_reason: 'Checkout could not be opened',
        p_actor_type: 'system',
      })
    }
    return fail('We could not start the payment. Please try again.', 502)
  }

  const { error: attachError } = await service.rpc('attach_checkout_session', {
    p_payment: payment.payment_id,
    p_session_id: session.id,
  })
  if (attachError) {
    // The payment was written off while Stripe was answering. Close the
    // session so nobody can pay into a payment the ledger has let go of.
    console.error('[Checkout] session refused by the ledger', {
      payment: payment.payment_id,
      session: session.id,
      error: attachError.message,
    })
    await stripe.checkout.sessions.expire(session.id).catch(() => undefined)
    return fail('That took too long. Please press Pay again.', 409)
  }

  return Response.json({ url: session.url })
}
