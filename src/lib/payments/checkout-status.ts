import type { PaymentStatus } from '@/types/database'

/** The parts of a re-fetched Checkout Session that decide our payment's status. */
export type SessionSnapshot = {
  /** Stripe's session status: 'open', 'complete' or 'expired'. */
  status: string | null
  /** 'paid', 'unpaid' or 'no_payment_required'. */
  paymentStatus: string
  /** The PaymentIntent's own status, when the session has one. */
  intentStatus: string | null
}

export type CheckoutTarget = Extract<
  PaymentStatus,
  'processing' | 'succeeded' | 'failed' | 'canceled'
>

/**
 * What our payment should become, given what Stripe says now. Null: nothing to
 * do yet (the session is still open) or nothing ever to do.
 *
 * Read from a re-fetched session, never from an event's snapshot, so events
 * arriving out of order all converge on the same answer; the database's state
 * machine then refuses anything that would move backwards.
 *
 * A completed session reads 'unpaid' both while a bank debit is clearing and
 * after it has failed, so for that case the PaymentIntent decides.
 */
export function checkoutTarget(s: SessionSnapshot): CheckoutTarget | null {
  if (s.paymentStatus === 'paid') return 'succeeded'
  if (s.paymentStatus === 'no_payment_required') return null
  if (s.status === 'expired') return 'canceled'
  if (s.status !== 'complete') return null

  switch (s.intentStatus) {
    case 'succeeded':
      return 'succeeded'
    case 'requires_payment_method':
    case 'canceled':
      return 'failed'
    default:
      // 'processing', or not yet known: the money is on its way.
      return 'processing'
  }
}

/** Our card-or-bank split from the method Stripe actually charged. */
export function stripeMethodFor(
  paymentMethodType: string | null
): 'stripe_card' | 'stripe_ach' | null {
  if (!paymentMethodType) return null
  return paymentMethodType === 'us_bank_account' ? 'stripe_ach' : 'stripe_card'
}
