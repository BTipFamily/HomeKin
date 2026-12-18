'use server'

import { isCommitteeRole } from '@/lib/roles'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { sendStatement } from '@/lib/statements'
import { type BookingMode } from '@/lib/event-pricing'
import { actionSuccess, failedWith, type ActionState } from '@/lib/action-state'

/**
 * Emails the member their statement without letting a mail failure undo the
 * change that triggered it.
 *
 * The signup is the thing the member asked for; the summary is a courtesy. A
 * refused SMTP login should not lose somebody's place at an event, so the
 * failure is logged (sendEmail already does that) and the action returns
 * normally. The trade-off is that a member is never told the email did not
 * arrive — the page redirects too quickly to say so. The committee report is
 * where a missing statement becomes visible.
 */
async function emailStatement(memberId: string, reunionId: string | undefined) {
  if (!reunionId) return
  try {
    await sendStatement(memberId, reunionId)
  } catch (e) {
    console.error('[Signups] Failed to send statement:', e instanceof Error ? e.message : e)
  }
}

/** The fields the capacity check depends on. */
type PricedEvent = {
  id: string
  reunion_id: string
  capacity: number | null
  cost_per_person: number
  booking_mode: BookingMode
}

/**
 * The work. Left throwing on purpose — the guards below raise messages already
 * written for a person to read ("Not enough capacity. Only 3 spots remaining."),
 * and the wrapper turns them into something the form can display. Rewriting each
 * guard into a return would risk losing one of those sentences.
 */
async function applySignup(formData: FormData) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')

  const { data: member } = await supabase
    .from('members')
    .select('id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) throw new Error('Member not found')

  const subEventId = formData.get('sub_event_id') as string
  const headcountRaw = formData.get('headcount') as string
  const guestNames = formData.get('guest_names') as string
  const bookingReference = (formData.get('booking_reference') as string | null)?.trim() || null
  const externalAmountRaw = (formData.get('external_amount') as string | null)?.trim()

  const headcount = parseInt(headcountRaw)
  if (headcount < 1) throw new Error('Headcount must be at least 1')

  const externalAmount =
    externalAmountRaw && externalAmountRaw !== '' ? Number.parseFloat(externalAmountRaw) : null
  if (externalAmount !== null && (!Number.isFinite(externalAmount) || externalAmount < 0)) {
    throw new Error('What you paid the vendor cannot be negative')
  }

  const { data: subEventRow } = await supabase
    .from('sub_events')
    .select('id, capacity, reunion_id, cost_per_person, booking_mode')
    .eq('id', subEventId)
    .single()

  const subEvent = subEventRow as PricedEvent | null
  const reunionId = subEvent?.reunion_id

  if (subEvent?.capacity) {
    // Via the security-definer function, not a direct query. The signups select
    // policy shows a member only their own rows, so asking the anon client for
    // everyone *else's* signups returned nothing and the capacity check passed
    // for every ordinary member — silently, and only for the people it exists
    // to limit.
    const { data: totalHeadcount } = await supabase.rpc('event_headcount', {
      p_sub_event: subEventId,
    })

    const { data: mine } = await supabase
      .from('signups')
      .select('headcount')
      .eq('sub_event_id', subEventId)
      .eq('member_id', member.id)
      .maybeSingle()

    // This upsert replaces the member's own signup rather than adding to it.
    const others = Number(totalHeadcount ?? 0) - Number(mine?.headcount ?? 0)
    if (others + headcount > subEvent.capacity) {
      throw new Error(
        `Not enough capacity. Only ${Math.max(subEvent.capacity - others, 0)} spots remaining.`
      )
    }
  }

  const { error } = await supabase.from('signups').upsert(
    {
      sub_event_id: subEventId,
      member_id: member.id,
      headcount,
      guest_names: guestNames || null,
      booking_reference: bookingReference,
      external_amount: externalAmount,
      status: 'pending',
    },
    { onConflict: 'sub_event_id,member_id' }
  )

  if (error) throw new Error(error.message)

  // No billing here. The signup triggers in migration 040 create the charge
  // (priced now, and frozen), change its quantity when the headcount changes,
  // and reprice everyone on a group event when the total crosses a tier. A
  // direct event, booked on the vendor's own site, gets no charge at all.

  revalidatePath(`/reunion/${reunionId}/events/${subEventId}`)
  revalidatePath(`/reunion/${reunionId}/signups`)
  revalidatePath(`/reunion/${reunionId}/budget`)
  revalidatePath(`/directory/${member.id}`)

  await emailStatement(member.id, reunionId)
}

async function removeSignup(signupId: string, reunionId: string, subEventId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')

  const { data: member } = await supabase
    .from('members')
    .select('id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) throw new Error('Member not found')

  const { error } = await supabase
    .from('signups')
    .delete()
    .eq('id', signupId)
    .eq('member_id', member.id)

  if (error) throw new Error(error.message)

  // The delete trigger voids this signup's charge rather than deleting it:
  // anything already paid stays on record and shows as a credit for the
  // treasurer to refund. On a group event the remaining families are repriced,
  // which can put their price back up if the total drops below a tier.

  revalidatePath(`/reunion/${reunionId}/events/${subEventId}`)
  revalidatePath(`/reunion/${reunionId}/signups`)
  revalidatePath(`/reunion/${reunionId}/budget`)
  revalidatePath(`/directory/${member.id}`)

  // Sent after cancelling too: what someone most wants to see when they pull
  // out of an event is confirmation that they are no longer being charged for
  // it. `buildStatement` returns null once they have nothing left in the
  // reunion, so a member with no remaining selections is not emailed an empty
  // table.
  await emailStatement(member.id, reunionId)
}

/**
 * Signing up, or changing how many you are bringing.
 *
 * No redirect: the page revalidates above, so staying put and saying it worked
 * is both simpler and better — a redirect on success throws away the only place
 * a failure could have been shown.
 */
export async function upsertSignup(
  _prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  try {
    await applySignup(formData)
  } catch (e) {
    return failedWith(e, 'Your signup could not be saved.')
  }
  return actionSuccess('Signup saved. A statement is on its way to your email.')
}

/** Pulling out. Arguments are bound at the call site; the form sends nothing. */
export async function cancelSignup(
  signupId: string,
  reunionId: string,
  subEventId: string,
  _prevState: ActionState,
  _formData: FormData
): Promise<ActionState> {
  try {
    await removeSignup(signupId, reunionId, subEventId)
  } catch (e) {
    return failedWith(e, 'Your signup could not be cancelled.')
  }
  return actionSuccess('Signup cancelled.')
}

// Not called from anywhere in the app today. Left as it was rather than
// converted — an unused action is a separate question from a broken one.
export async function confirmSignup(signupId: string, reunionId: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')

  const { data: member } = await supabase
    .from('members')
    .select('role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member || !isCommitteeRole(member.role)) {
    throw new Error('Committee access required')
  }

  const { error } = await supabase
    .from('signups')
    .update({ status: 'confirmed' })
    .eq('id', signupId)

  if (error) throw new Error(error.message)
  revalidatePath(`/reunion/${reunionId}`)
}
