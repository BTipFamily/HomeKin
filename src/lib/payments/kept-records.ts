import type { SupabaseClient } from '@supabase/supabase-js'

// Card payment records are kept (migration 042). A payment made through Stripe
// can only be removed once no money is left in it: the checkout failed or was
// cancelled, or it was refunded in full. The database refuses any other delete. The delete screens ask the same
// question first, so the button is disabled with the reason instead of failing
// after somebody has typed a confirmation.

/** Methods whose records Stripe also holds. */
export const CARD_METHODS = ['stripe_card', 'stripe_ach'] as const

/** The only card payment statuses that may be deleted: no money is left in them. */
export const REMOVABLE_CARD_STATUSES = ['failed', 'canceled', 'refunded'] as const

/**
 * How many kept card payments a reunion or a member has. Pass the client that
 * is already scoped correctly: the caller's RLS client, or the service client
 * after the caller has checked the reunion or member belongs to its family.
 */
export async function keptCardPaymentCount(
  client: SupabaseClient,
  filter: { reunionId?: string; memberId?: string }
): Promise<number> {
  if (!filter.reunionId && !filter.memberId) return 0
  let query = client
    .from('payments')
    .select('id', { count: 'exact', head: true })
    .in('method', [...CARD_METHODS])
    .not('status', 'in', `(${REMOVABLE_CARD_STATUSES.join(',')})`)
  if (filter.reunionId) query = query.eq('reunion_id', filter.reunionId)
  if (filter.memberId) query = query.eq('payer_member_id', filter.memberId)
  const { count, error } = await query
  // Unknown is not zero: a preview that cannot tell must not offer the delete.
  if (error) throw new Error(`Could not check card payments: ${error.message}`)
  return count ?? 0
}

function payments(count: number): string {
  return `${count} card payment${count === 1 ? '' : 's'}`
}

const WHY =
  'HomeKin keeps these records until the payment is refunded in full. Failed and cancelled checkouts do not count, and one still open expires within 40 minutes.'

export function reunionBlocker(count: number): string | null {
  if (count === 0) return null
  return `This reunion has ${payments(count)} made through Stripe, so it cannot be deleted. ${WHY}`
}

export function memberBlocker(count: number): string | null {
  if (count === 0) return null
  return `This person has made ${payments(count)} through Stripe, so their profile cannot be deleted. ${WHY} If this is a duplicate profile, merge it into the other one instead: the payments move with it.`
}

export function accountBlocker(count: number): string | null {
  if (count === 0) return null
  return `You have made ${payments(count)} through Stripe, so your account cannot be deleted. ${WHY}`
}
