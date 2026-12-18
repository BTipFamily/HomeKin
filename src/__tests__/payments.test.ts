import { describe, expect, it } from 'vitest'
import {
  achEnabled,
  checkoutCancelUrl,
  checkoutReturnUrl,
  maxPaymentCents,
  originAllowed,
  stripeKeyMode,
  stripeKeyProblem,
} from '@/lib/payments/config'
import { checkoutTarget, stripeMethodFor } from '@/lib/payments/checkout-status'
import { paymentStatusLabel } from '@/lib/payments/status-labels'
import type { PaymentStatus } from '@/types/database'

describe('stripe key guard', () => {
  it('reads the mode from secret and restricted keys', () => {
    expect(stripeKeyMode('sk_test_abc')).toBe('test')
    expect(stripeKeyMode('rk_test_abc')).toBe('test')
    expect(stripeKeyMode('sk_live_abc')).toBe('live')
    expect(stripeKeyMode('rk_live_abc')).toBe('live')
    expect(stripeKeyMode('pk_live_abc')).toBeNull()
    expect(stripeKeyMode(undefined)).toBeNull()
  })

  it('refuses a live key anywhere but production', () => {
    expect(stripeKeyProblem('rk_live_x', 'preview')).toMatch(/live/i)
    expect(stripeKeyProblem('sk_live_x', undefined)).toMatch(/live/i)
    expect(stripeKeyProblem('rk_live_x', 'production')).toBeNull()
  })

  it('refuses a test key in production', () => {
    expect(stripeKeyProblem('sk_test_x', 'production')).toMatch(/test/i)
    expect(stripeKeyProblem('sk_test_x', 'preview')).toBeNull()
    expect(stripeKeyProblem('sk_test_x', undefined)).toBeNull()
  })

  it('lets an unset key through, for builds and local work', () => {
    expect(stripeKeyProblem(undefined, 'production')).toBeNull()
  })
})

describe('payment settings', () => {
  it('caps a payment at $2,000 unless configured', () => {
    expect(maxPaymentCents(undefined)).toBe(200_000)
    expect(maxPaymentCents('50000')).toBe(50_000)
    expect(maxPaymentCents('nonsense')).toBe(200_000)
    expect(maxPaymentCents('-5')).toBe(200_000)
    expect(maxPaymentCents('12.5')).toBe(200_000)
  })

  it('keeps bank debit off unless switched on exactly', () => {
    expect(achEnabled(undefined)).toBe(false)
    expect(achEnabled('1')).toBe(false)
    expect(achEnabled('TRUE')).toBe(false)
    expect(achEnabled('true')).toBe(true)
  })
})

describe('originAllowed', () => {
  const app = 'https://homekin.example'

  it('accepts the configured app origin', () => {
    expect(originAllowed('https://homekin.example', app, 'other.vercel.app')).toBe(true)
  })

  it('accepts the request’s own host, for preview deployments', () => {
    expect(originAllowed('https://pr-1.vercel.app', app, 'pr-1.vercel.app')).toBe(true)
  })

  it('refuses another site, a missing origin and junk', () => {
    expect(originAllowed('https://evil.example', app, 'homekin.example')).toBe(false)
    expect(originAllowed(null, app, 'homekin.example')).toBe(false)
    expect(originAllowed('not a url', app, 'homekin.example')).toBe(false)
    expect(originAllowed('https://homekin.example.evil.io', app, null)).toBe(false)
  })
})

describe('checkout URLs', () => {
  it('leaves Stripe’s placeholder unencoded', () => {
    expect(checkoutReturnUrl('https://a.b', 'r1')).toBe(
      'https://a.b/reunion/r1/payments/return?session_id={CHECKOUT_SESSION_ID}'
    )
  })

  it('sends a member who backs out to their balance with the payment to release', () => {
    expect(checkoutCancelUrl('https://a.b', 'r1', 'p1')).toBe(
      'https://a.b/reunion/r1/payments?canceled=p1'
    )
  })
})

describe('checkoutTarget', () => {
  const t = (status: string | null, paymentStatus: string, intentStatus: string | null = null) =>
    checkoutTarget({ status, paymentStatus, intentStatus })

  it('marks a paid session succeeded, whatever else it says', () => {
    expect(t('complete', 'paid', 'succeeded')).toBe('succeeded')
    expect(t('complete', 'paid', null)).toBe('succeeded')
  })

  it('does nothing while the session is still open', () => {
    expect(t('open', 'unpaid')).toBeNull()
  })

  it('cancels an expired session that was never paid', () => {
    expect(t('expired', 'unpaid')).toBe('canceled')
  })

  it('never acts on a session with nothing to pay', () => {
    expect(t('complete', 'no_payment_required')).toBeNull()
  })

  it('reads the intent for a completed, unpaid session (bank debit)', () => {
    expect(t('complete', 'unpaid', 'processing')).toBe('processing')
    expect(t('complete', 'unpaid', null)).toBe('processing')
    expect(t('complete', 'unpaid', 'succeeded')).toBe('succeeded')
    expect(t('complete', 'unpaid', 'requires_payment_method')).toBe('failed')
    expect(t('complete', 'unpaid', 'canceled')).toBe('failed')
  })
})

describe('stripeMethodFor', () => {
  it('splits bank debit from everything paid by card or wallet', () => {
    expect(stripeMethodFor('us_bank_account')).toBe('stripe_ach')
    expect(stripeMethodFor('card')).toBe('stripe_card')
    expect(stripeMethodFor('link')).toBe('stripe_card')
    expect(stripeMethodFor(null)).toBeNull()
  })
})

describe('paymentStatusLabel', () => {
  const all: PaymentStatus[] = [
    'pending',
    'processing',
    'succeeded',
    'failed',
    'canceled',
    'pending_confirmation',
    'rejected',
    'refunded',
    'partially_refunded',
    'disputed',
  ]

  it('has plain words for every status', () => {
    for (const s of all) {
      const { label } = paymentStatusLabel(s)
      expect(label.length).toBeGreaterThan(0)
      expect(label).not.toMatch(/_/)
    }
  })

  it('uses the words the spec asks for', () => {
    expect(paymentStatusLabel('pending').label).toBe('Confirming')
    expect(paymentStatusLabel('succeeded').label).toBe('Paid')
    expect(paymentStatusLabel('processing').label).toBe('Bank transfer in progress (3–5 days)')
    expect(paymentStatusLabel('refunded').label).toBe('Refunded')
  })
})
