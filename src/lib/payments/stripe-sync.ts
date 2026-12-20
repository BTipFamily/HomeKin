import 'server-only'
import type Stripe from 'stripe'
import { stripe } from '@/lib/stripe'
import { createServiceClient } from '@/lib/supabase/server'
import { appOrigin, familySlugFor, sendReceipt } from '@/lib/statements'
import { sendEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/email-layout'
import { withFamilyParam } from '@/lib/family'
import { stripePaymentMethodSlug } from '@/lib/stripe-payment-method'
import type { PaymentStatus } from '@/types/database'
import { checkoutTarget, stripeMethodFor, type CheckoutTarget } from './checkout-status'

// Everything that brings Stripe's view of a payment into the ledger. Shared by
// the webhook, the return page, the status poll and the checkout route, so
// there is one way a Stripe payment changes status, and it is idempotent.
//
// Logging rule: IDs, types and statuses only. Never a Stripe object, a name,
// an email or a card detail.

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function intentIdOf(intent: string | Stripe.PaymentIntent | null | undefined): string | null {
  if (!intent) return null
  return typeof intent === 'string' ? intent : intent.id
}

/** Statuses that mean a move to the key already happened, or was overtaken. */
const ALREADY_THERE: Record<CheckoutTarget, PaymentStatus[]> = {
  processing: ['processing', 'succeeded', 'partially_refunded', 'refunded', 'disputed', 'failed'],
  succeeded: ['succeeded', 'partially_refunded', 'refunded', 'disputed'],
  failed: ['failed', 'canceled'],
  canceled: ['canceled', 'failed'],
}

export type SyncResult = { paymentId: string; status: PaymentStatus; changed: boolean }

/**
 * Who is bringing Stripe's view into the ledger, for the audit log: the webhook,
 * or the app itself (the return page, the checkout route, a released checkout).
 */
export type SyncActor = 'webhook' | 'system'

type IntentDetails = {
  methodType: string | null
  methodSlug: string | null
  feeCents: number | null
}

/** How long to wait before asking Stripe a second time for a fee it had not reported yet. */
const FEE_RETRY_MS = 1500

/**
 * Which wallet or card brand was charged, and Stripe's fee. A second call, and
 * allowed to fail: a restricted key without Balance Transactions read access
 * costs the fee figure, never the payment.
 *
 * With `waitForFee`, a charge read back without its fee is read once more after
 * a short pause: the webhook can arrive within a second of the charge, before
 * Stripe serves the balance transaction. Whatever is still missing after that,
 * the nightly reconciliation fills in (fillStripeFee).
 */
async function intentDetails(intentId: string, waitForFee = false): Promise<IntentDetails> {
  const first = await readIntentDetails(intentId)
  if (!waitForFee || first.feeCents !== null) return first
  await new Promise((resolve) => setTimeout(resolve, FEE_RETRY_MS))
  const second = await readIntentDetails(intentId)
  return {
    methodType: second.methodType ?? first.methodType,
    methodSlug: second.methodSlug ?? first.methodSlug,
    feeCents: second.feeCents,
  }
}

async function readIntentDetails(intentId: string): Promise<IntentDetails> {
  try {
    const intent = await stripe.paymentIntents.retrieve(intentId, {
      expand: ['payment_method', 'latest_charge.balance_transaction'],
    })
    const method = typeof intent.payment_method === 'string' ? null : intent.payment_method
    const charge = typeof intent.latest_charge === 'string' ? null : intent.latest_charge
    const txn =
      charge && typeof charge.balance_transaction !== 'string' ? charge.balance_transaction : null
    return {
      methodType: method?.type ?? null,
      methodSlug: stripePaymentMethodSlug(method),
      feeCents: txn?.fee ?? null,
    }
  } catch (e) {
    console.error('[Payments] could not read payment details', {
      intent: intentId,
      error: errorMessage(e),
    })
    return { methodType: null, methodSlug: null, feeCents: null }
  }
}

/**
 * Brings one Checkout Session's outcome into the ledger.
 *
 * Re-fetches the session from Stripe rather than trusting whoever is asking
 * (an event payload, a URL parameter), finds our payment from the id we put in
 * its metadata, and moves that payment through the state machine. Safe to call
 * any number of times, from anywhere. Null when the session is not one of ours.
 *
 * `actor` is who asked, for the audit log: the webhook, or the app itself.
 */
export async function syncCheckoutSession(
  sessionId: string,
  actor: SyncActor = 'webhook'
): Promise<SyncResult | null> {
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['payment_intent'],
  })

  const paymentId = session.metadata?.payment_id ?? session.client_reference_id
  if (!paymentId) {
    // Sessions opened before migration 040 carry only a balance_id. Nothing to
    // settle here; the reconciliation reports them for the treasurer.
    console.error('[Payments] session has no payment_id', {
      session: session.id,
      legacy: Boolean(session.metadata?.balance_id),
    })
    return null
  }

  const service = createServiceClient()
  const { data: payment } = await service
    .from('payments')
    .select('id, status, stripe_checkout_session_id')
    .eq('id', paymentId)
    .maybeSingle()
  if (!payment) {
    console.error('[Payments] no payment for session', { session: session.id, payment: paymentId })
    return null
  }
  if (payment.stripe_checkout_session_id && payment.stripe_checkout_session_id !== session.id) {
    console.error('[Payments] session does not match its payment', {
      session: session.id,
      payment: paymentId,
    })
    return null
  }

  const intent = typeof session.payment_intent === 'string' ? null : session.payment_intent
  const target = checkoutTarget({
    status: session.status,
    paymentStatus: session.payment_status,
    intentStatus: intent?.status ?? null,
  })

  if (!payment.stripe_checkout_session_id) {
    // The webhook beat the checkout route's own attach. Refused when the
    // payment is no longer pending, which is a conflict worth hearing about
    // only if Stripe took money.
    const { error } = await service.rpc('attach_checkout_session', {
      p_payment: paymentId,
      p_session_id: session.id,
    })
    if (error) {
      if (target === 'succeeded' || target === 'processing') {
        console.error('[Payments] payment state conflict', {
          payment: paymentId,
          session: session.id,
          status: payment.status,
          to: target,
        })
      }
      return { paymentId, status: payment.status as PaymentStatus, changed: false }
    }
  }

  if (!target) return { paymentId, status: payment.status as PaymentStatus, changed: false }

  const intentId = intentIdOf(session.payment_intent)
  const details =
    intentId && (target === 'succeeded' || target === 'processing')
      ? await intentDetails(intentId, target === 'succeeded')
      : { methodType: null, methodSlug: null, feeCents: null }

  const { data: changed, error } = await service.rpc('sync_stripe_payment', {
    p_payment: paymentId,
    p_to: target,
    p_payment_intent: intentId,
    p_method: stripeMethodFor(details.methodType),
    p_stripe_payment_method: details.methodSlug,
    p_fee_cents: target === 'succeeded' ? details.feeCents : null,
    p_reason:
      target === 'canceled'
        ? 'Checkout expired'
        : target === 'failed'
          ? 'Payment did not go through'
          : null,
    p_actor_type: actor,
  })
  if (error) throw new Error(`Could not move payment ${paymentId} to ${target}: ${error.message}`)

  const { data: after } = await service
    .from('payments')
    .select('status')
    .eq('id', paymentId)
    .maybeSingle()
  const status = ((after?.status as PaymentStatus | undefined) ?? payment.status) as PaymentStatus

  if (!changed && !ALREADY_THERE[target].includes(status)) {
    // The state machine refused: Stripe says one thing, the ledger was already
    // somewhere it cannot come back from. Retrying cannot fix that, so it is
    // logged loudly and left to the reconciliation and the treasurer.
    console.error('[Payments] payment state conflict', { payment: paymentId, status, to: target })
  }

  // After the database call has committed, never inside it. Once only: a
  // replay changes nothing and sends nothing. A mail failure is not a sync
  // failure.
  if (changed && target === 'succeeded') {
    try {
      await sendReceipt(paymentId)
    } catch (e) {
      console.error('[Payments] receipt failed', { payment: paymentId, error: errorMessage(e) })
    }
  }

  return { paymentId, status, changed: Boolean(changed) }
}

/**
 * Fills in the intent on a payment converted from the old ledger, which may
 * have been recorded with only its Checkout Session. True when it found one.
 */
async function adoptIntent(paymentIntentId: string): Promise<boolean> {
  const sessions = await stripe.checkout.sessions.list({
    payment_intent: paymentIntentId,
    limit: 1,
  })
  const sessionId = sessions.data[0]?.id
  if (!sessionId) return false
  const service = createServiceClient()
  const { data: payment } = await service
    .from('payments')
    .select('id, status')
    .eq('stripe_checkout_session_id', sessionId)
    .is('stripe_payment_intent_id', null)
    .maybeSingle()
  if (!payment) return false
  // Same status in, same status out: this only records the intent.
  const { error } = await service.rpc('sync_stripe_payment', {
    p_payment: payment.id,
    p_to: payment.status,
    p_payment_intent: paymentIntentId,
  })
  if (error) throw new Error(`Could not record intent for ${payment.id}: ${error.message}`)
  return true
}

/**
 * Mirrors every Stripe refund on a payment intent into the ledger, including
 * ones made in the Stripe dashboard. The whole list rather than one event's
 * delta: one call per Stripe refund, keyed on its id, is exact by construction
 * and heals any event that went missing. False when the intent is not ours.
 */
export async function syncRefunds(paymentIntentId: string): Promise<boolean> {
  const refunds = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 })
  const service = createServiceClient()
  let adopted = false

  for (const refund of refunds.data) {
    const sync = () =>
      service.rpc('sync_stripe_refund', {
        p_payment_intent: paymentIntentId,
        p_stripe_refund_id: refund.id,
        p_amount_cents: refund.amount,
        p_status: refund.status ?? 'pending',
      })
    let { data: ours, error } = await sync()
    if (!error && !ours && !adopted) {
      adopted = await adoptIntent(paymentIntentId)
      if (adopted) ({ data: ours, error } = await sync())
    }
    if (error) throw new Error(`Could not record refund ${refund.id}: ${error.message}`)
    if (!ours) {
      console.error('[Payments] refund for a payment that is not ours', {
        intent: paymentIntentId,
        refund: refund.id,
      })
      return false
    }
  }
  return true
}

/**
 * Settles the payment behind an intent the ledger does not know yet, from the
 * Checkout Session that took it. False when the session is not one of ours.
 */
async function bringInPayment(paymentIntentId: string): Promise<boolean> {
  const sessions = await stripe.checkout.sessions.list({
    payment_intent: paymentIntentId,
    limit: 1,
  })
  const sessionId = sessions.data[0]?.id
  if (!sessionId) return false
  if (await syncCheckoutSession(sessionId)) return true
  // Converted from the old ledger: its session names no payment.
  return adoptIntent(paymentIntentId)
}

/** The payment is here, but Stripe's "paid" has not reached it yet. */
const UNSETTLED: PaymentStatus[] = ['pending', 'processing']

/**
 * A dispute opened or closed. Moves the payment, and when one is opened tells
 * the family's treasurers and admins, who have a deadline to respond at Stripe.
 *
 * Stripe may send the dispute before we have recorded the payment it is about.
 * The payment is brought in first then, rather than the dispute being written
 * off as someone else's. Throws when that does not settle it, so Stripe sends
 * the event again.
 */
export async function syncDispute(
  dispute: Stripe.Dispute,
  event: 'created' | 'closed'
): Promise<boolean> {
  const intentId = intentIdOf(dispute.payment_intent)
  if (!intentId) {
    console.error('[Payments] dispute has no payment intent', { dispute: dispute.id })
    return false
  }
  const record = async () => {
    const { data, error } = await createServiceClient().rpc('stripe_dispute', {
      p_payment_intent: intentId,
      p_dispute_id: dispute.id,
      p_event: event,
      p_status: dispute.status,
    })
    if (error) throw new Error(`Could not record dispute ${dispute.id}: ${error.message}`)
    return data as {
      payment_id: string
      family_id: string
      reunion_id: string
      status: PaymentStatus
      changed: boolean
    } | null
  }

  let result = await record()
  if (!result || UNSETTLED.includes(result.status)) {
    if (!(await bringInPayment(intentId)) && !result) {
      console.error('[Payments] dispute on a payment that is not ours', { dispute: dispute.id })
      return false
    }
    result = await record()
    if (!result || UNSETTLED.includes(result.status)) {
      throw new Error(`Dispute ${dispute.id} arrived before its payment settled`)
    }
  }
  console.warn('[Payments] dispute', {
    dispute: dispute.id,
    payment: result.payment_id,
    event,
    status: dispute.status,
    changed: result.changed,
  })
  if (result.changed && event === 'created') {
    try {
      await alertTreasurers(result.family_id, result.reunion_id, dispute)
    } catch (e) {
      console.error('[Payments] dispute alert failed', {
        dispute: dispute.id,
        error: errorMessage(e),
      })
    }
  }
  return true
}

async function alertTreasurers(familyId: string, reunionId: string, dispute: Stripe.Dispute) {
  const service = createServiceClient()
  const [{ data: people }, { data: reunion }] = await Promise.all([
    service
      .from('members')
      .select('email')
      .eq('family_id', familyId)
      .in('role', ['treasurer', 'admin'])
      .not('email', 'is', null),
    service.from('reunions').select('name').eq('id', reunionId).maybeSingle(),
  ])
  const link = withFamilyParam(
    `${appOrigin()}/reunion/${reunionId}/budget`,
    await familySlugFor(familyId)
  )
  const dueBy = dispute.evidence_details?.due_by
    ? new Date(dispute.evidence_details.due_by * 1000).toDateString()
    : null
  const name = (reunion?.name as string | undefined) ?? 'the reunion'
  const amount = `$${(dispute.amount / 100).toFixed(2)}`

  for (const person of (people ?? []) as { email: string }[]) {
    await sendEmail({
      to: person.email,
      subject: `A ${amount} payment for ${name} was disputed`,
      html: `<p>A card payment of ${amount} for ${escapeHtml(name)} has been disputed with the payer's bank.</p>
<p>The money is on hold until the bank decides. Respond in the Stripe dashboard${dueBy ? ` before <strong>${escapeHtml(dueBy)}</strong>` : ''} with anything that shows the payment was for the reunion: the signup, receipts, messages.</p>
<p><a href="${escapeHtml(link)}">Open the reunion's payments</a></p>`,
    })
  }
}

/**
 * Expires a member's own open checkout at Stripe and brings the result into
 * the ledger: canceled if they really backed out, succeeded if they had in
 * fact paid in another tab. Used when they come back from Stripe's cancel
 * link, and before they start a checkout for a different set of charges.
 */
export async function releaseCheckout(paymentId: string, payerMemberId: string): Promise<void> {
  const { data: payment } = await createServiceClient()
    .from('payments')
    .select('id, status, stripe_checkout_session_id')
    .eq('id', paymentId)
    .eq('payer_member_id', payerMemberId)
    .maybeSingle()
  if (!payment || payment.status !== 'pending' || !payment.stripe_checkout_session_id) return

  const sessionId = payment.stripe_checkout_session_id as string
  try {
    await stripe.checkout.sessions.expire(sessionId)
  } catch (e) {
    // Already complete or already expired: the sync below reads which.
    console.warn('[Payments] could not expire session', {
      session: sessionId,
      error: errorMessage(e),
    })
  }
  await syncCheckoutSession(sessionId, 'system')
}

/**
 * Fills in Stripe's fee on a payment recorded without one: the fee was not
 * served yet when the payment was synced, or the key could not read it then.
 * The fee is Stripe's own figure about money already taken, so this changes no
 * status, no amount and nobody's balance. True when a fee was recorded.
 *
 * Goes through sync_stripe_payment with the payment's current status as the
 * target: the function records the fee, and a move to the status a payment
 * already has is a no-op that writes nothing to the audit log.
 */
export async function fillStripeFee(payment: {
  id: string
  status: PaymentStatus
  stripe_payment_intent_id: string | null
}): Promise<boolean> {
  if (!payment.stripe_payment_intent_id) return false
  const details = await readIntentDetails(payment.stripe_payment_intent_id)
  if (details.feeCents === null) return false
  const { error } = await createServiceClient().rpc('sync_stripe_payment', {
    p_payment: payment.id,
    p_to: payment.status,
    p_fee_cents: details.feeCents,
    p_actor_type: 'cron',
  })
  if (error) {
    console.error('[Payments] could not record fee', { payment: payment.id, error: error.message })
    return false
  }
  return true
}

/**
 * Releases the member's other open checkouts in this reunion that cover any of
 * these charges, so choosing a different set does not leave them reserved for
 * the life of the abandoned session. The exact same set is left alone: that
 * one is reused.
 */
export async function releaseOverlappingCheckouts(
  payerMemberId: string,
  reunionId: string,
  chargeIds: string[]
): Promise<void> {
  const service = createServiceClient()
  const { data: open } = await service
    .from('payments')
    .select('id, payment_allocations(charge_id)')
    .eq('payer_member_id', payerMemberId)
    .eq('reunion_id', reunionId)
    .eq('status', 'pending')
    .in('method', ['stripe_card', 'stripe_ach'])
    .not('stripe_checkout_session_id', 'is', null)

  const wanted = [...chargeIds].sort().join(',')
  for (const row of (open ?? []) as {
    id: string
    payment_allocations: { charge_id: string }[]
  }[]) {
    const ids = row.payment_allocations.map((a) => a.charge_id)
    if (ids.slice().sort().join(',') === wanted) continue
    if (ids.some((id) => chargeIds.includes(id))) await releaseCheckout(row.id, payerMemberId)
  }
}
