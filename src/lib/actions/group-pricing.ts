// Deliberately not 'use server': that would make repriceGroupEvent a network-
// reachable action taking any event id and running with the service role.
// Only other server actions (sub-events) call it, after their own role and
// family checks.
import { createServiceClient } from '@/lib/supabase/server'

/**
 * Reprices every active charge on a group event from the current total
 * headcount and tier ladder.
 *
 * A group rate is a fact about the whole event, so when a threshold is crossed
 * everybody's price moves — down as well as up, including families who already
 * paid the old rate, who are left with a credit to refund. The work is done by
 * reprice_group_event in the database (migration 040), which audits each
 * change. Signups and cancellations reprice through their own triggers; this
 * is for the one change a trigger cannot see coming: the committee editing the
 * tiers themselves.
 */
export async function repriceGroupEvent(subEventId: string): Promise<void> {
  const { error } = await createServiceClient().rpc('reprice_group_event', {
    p_sub_event: subEventId,
  })
  if (error) throw new Error(`Could not reprice the event: ${error.message}`)
}
