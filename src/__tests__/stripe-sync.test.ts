import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stripe and Supabase are faked: these tests are about what stripe-sync asks
// the database to record, not about either service.

const sessionsRetrieve = vi.fn()
const intentsRetrieve = vi.fn()
vi.mock('@/lib/stripe', () => ({
  stripe: {
    checkout: { sessions: { retrieve: sessionsRetrieve, expire: vi.fn() } },
    paymentIntents: { retrieve: intentsRetrieve },
  },
}))

const rpc = vi.fn()
let paymentRow: Record<string, unknown> | null = null
vi.mock('@/lib/supabase/server', () => ({
  createServiceClient: () => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: paymentRow }),
    }
    return { from: () => query, rpc }
  },
}))

vi.mock('@/lib/statements', () => ({
  appOrigin: () => 'http://localhost:3000',
  familySlugFor: async () => null,
  sendReceipt: vi.fn(async () => undefined),
}))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/family', () => ({ withFamilyParam: (url: string) => url }))

const { syncCheckoutSession, fillStripeFee } = await import('@/lib/payments/stripe-sync')

function paidSession() {
  return {
    id: 'cs_test_1',
    status: 'complete',
    payment_status: 'paid',
    metadata: { payment_id: 'pay_1' },
    client_reference_id: 'pay_1',
    payment_intent: { id: 'pi_1', status: 'succeeded' },
  }
}

function intent(fee: number | null) {
  return {
    id: 'pi_1',
    payment_method: { type: 'card', card: { brand: 'visa' } },
    latest_charge: {
      id: 'ch_1',
      balance_transaction: fee === null ? null : { id: 'txn_1', fee },
    },
  }
}

/** The arguments of the one sync_stripe_payment call. */
function syncCall() {
  const call = rpc.mock.calls.find(([name]) => name === 'sync_stripe_payment')
  expect(call).toBeDefined()
  return call![1] as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  paymentRow = { id: 'pay_1', status: 'pending', stripe_checkout_session_id: 'cs_test_1' }
  rpc.mockResolvedValue({ data: true, error: null })
  sessionsRetrieve.mockResolvedValue(paidSession())
})

afterEach(() => {
  vi.useRealTimers()
})

describe('syncCheckoutSession', () => {
  it('records the webhook as the actor by default', async () => {
    intentsRetrieve.mockResolvedValue(intent(88))
    await syncCheckoutSession('cs_test_1')
    expect(syncCall().p_actor_type).toBe('webhook')
  })

  it('records the app itself when the return page or checkout route asks', async () => {
    intentsRetrieve.mockResolvedValue(intent(88))
    await syncCheckoutSession('cs_test_1', 'system')
    expect(syncCall().p_actor_type).toBe('system')
  })

  it('asks Stripe once more for a fee it had not served yet', async () => {
    vi.useFakeTimers()
    intentsRetrieve.mockResolvedValueOnce(intent(null)).mockResolvedValueOnce(intent(88))
    const done = syncCheckoutSession('cs_test_1')
    await vi.runAllTimersAsync()
    await done
    expect(intentsRetrieve).toHaveBeenCalledTimes(2)
    expect(syncCall().p_fee_cents).toBe(88)
  })

  it('does not wait when the fee is there the first time', async () => {
    intentsRetrieve.mockResolvedValue(intent(88))
    await syncCheckoutSession('cs_test_1')
    expect(intentsRetrieve).toHaveBeenCalledTimes(1)
    expect(syncCall().p_fee_cents).toBe(88)
  })

  it('still records the payment when the fee never comes', async () => {
    vi.useFakeTimers()
    intentsRetrieve.mockResolvedValue(intent(null))
    const done = syncCheckoutSession('cs_test_1')
    await vi.runAllTimersAsync()
    const result = await done
    expect(syncCall()).toMatchObject({ p_to: 'succeeded', p_fee_cents: null })
    expect(result?.paymentId).toBe('pay_1')
  })
})

describe('fillStripeFee', () => {
  const recorded = {
    id: 'pay_1',
    status: 'succeeded' as const,
    stripe_payment_intent_id: 'pi_1',
  }

  it('records the fee without moving the payment', async () => {
    intentsRetrieve.mockResolvedValue(intent(88))
    expect(await fillStripeFee(recorded)).toBe(true)
    expect(syncCall()).toMatchObject({
      p_payment: 'pay_1',
      p_to: 'succeeded',
      p_fee_cents: 88,
      p_actor_type: 'cron',
    })
  })

  it('keeps a refunded payment refunded', async () => {
    intentsRetrieve.mockResolvedValue(intent(88))
    await fillStripeFee({ ...recorded, status: 'refunded' })
    expect(syncCall().p_to).toBe('refunded')
  })

  it('does nothing when Stripe still has no fee', async () => {
    intentsRetrieve.mockResolvedValue(intent(null))
    expect(await fillStripeFee(recorded)).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('does nothing without a payment intent', async () => {
    expect(await fillStripeFee({ ...recorded, stripe_payment_intent_id: null })).toBe(false)
    expect(intentsRetrieve).not.toHaveBeenCalled()
  })
})
