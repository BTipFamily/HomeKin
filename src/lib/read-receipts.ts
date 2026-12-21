import { createServiceClient } from '@/lib/supabase/server'

/**
 * Records that a member has seen everything in a channel.
 *
 * Only the write, with no revalidatePath: the reunion page calls this while it
 * renders, where revalidating throws and the page came back as an error the
 * first time anyone opened it with an unread announcement. Actions that need
 * the caches refreshed go through markChannelRead (actions/chat.ts).
 *
 * Uses the service client, so callers pass the signed-in member's own ids.
 */
export async function recordChannelRead({
  memberId,
  familyId,
  reunionId,
  subEventId = null,
  channel,
}: {
  memberId: string
  familyId: string
  reunionId: string
  subEventId?: string | null
  channel: 'chat' | 'announcements'
}): Promise<void> {
  const service = createServiceClient()

  // Two partial unique indexes cover the nullable sub_event_id, which onConflict
  // cannot target, so look first and then write.
  let query = service
    .from('read_receipts')
    .select('id')
    .eq('member_id', memberId)
    .eq('channel', channel)
    .eq('reunion_id', reunionId)

  query = subEventId ? query.eq('sub_event_id', subEventId) : query.is('sub_event_id', null)

  const { data: existing } = await query.maybeSingle()
  const now = new Date().toISOString()

  if (existing) {
    await service.from('read_receipts').update({ last_read_at: now }).eq('id', existing.id)
  } else {
    await service.from('read_receipts').insert({
      // Explicit so the family trigger refuses a reunion from another family.
      family_id: familyId,
      member_id: memberId,
      reunion_id: reunionId,
      channel,
      sub_event_id: subEventId,
      last_read_at: now,
    })
  }
}
