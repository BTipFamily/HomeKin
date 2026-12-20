import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  accountBlocker,
  keptCardPaymentCount,
  memberBlocker,
  reunionBlocker,
} from '@/lib/payments/kept-records'

// The delete screens must ask the same question migration 042 enforces: card
// payments that are not failed, cancelled or fully refunded. A fake client records the query.

function fakeClient(result: { count: number | null; error: { message: string } | null }) {
  const calls: unknown[][] = []
  const query = {
    select: (...args: unknown[]) => (calls.push(['select', ...args]), query),
    in: (...args: unknown[]) => (calls.push(['in', ...args]), query),
    not: (...args: unknown[]) => (calls.push(['not', ...args]), query),
    eq: (...args: unknown[]) => (calls.push(['eq', ...args]), query),
    then: (resolve: (value: typeof result) => unknown) => resolve(result),
  }
  const client = {
    from: (table: string) => (calls.push(['from', table]), query),
  } as unknown as SupabaseClient
  return { client, calls }
}

describe('keptCardPaymentCount', () => {
  it('counts card payments that are not failed, cancelled or refunded, for one reunion', async () => {
    const { client, calls } = fakeClient({ count: 2, error: null })
    await expect(keptCardPaymentCount(client, { reunionId: 'r1' })).resolves.toBe(2)
    expect(calls).toEqual([
      ['from', 'payments'],
      ['select', 'id', { count: 'exact', head: true }],
      ['in', 'method', ['stripe_card', 'stripe_ach']],
      ['not', 'status', 'in', '(failed,canceled,refunded)'],
      ['eq', 'reunion_id', 'r1'],
    ])
  })

  it('filters by payer for a member', async () => {
    const { client, calls } = fakeClient({ count: 0, error: null })
    await expect(keptCardPaymentCount(client, { memberId: 'm1' })).resolves.toBe(0)
    expect(calls).toContainEqual(['eq', 'payer_member_id', 'm1'])
    expect(calls).not.toContainEqual(expect.arrayContaining(['eq', 'reunion_id']))
  })

  it('never counts the whole table when given nothing to filter by', async () => {
    const { client, calls } = fakeClient({ count: 99, error: null })
    await expect(keptCardPaymentCount(client, {})).resolves.toBe(0)
    expect(calls).toEqual([])
  })

  it('fails closed: an unreadable count is an error, not zero', async () => {
    const { client } = fakeClient({ count: null, error: { message: 'boom' } })
    await expect(keptCardPaymentCount(client, { reunionId: 'r1' })).rejects.toThrow(
      'Could not check card payments'
    )
  })
})

describe('blocker messages', () => {
  it('say nothing when there are no kept card payments', () => {
    expect(reunionBlocker(0)).toBeNull()
    expect(memberBlocker(0)).toBeNull()
    expect(accountBlocker(0)).toBeNull()
  })

  it('name the count, with the right plural', () => {
    expect(reunionBlocker(1)).toContain('1 card payment made through Stripe')
    expect(reunionBlocker(3)).toContain('3 card payments made through Stripe')
  })

  it('point a duplicate profile at merging', () => {
    expect(memberBlocker(1)).toContain('merge it into the other one')
  })
})
