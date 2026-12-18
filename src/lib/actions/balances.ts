'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { sendReceipt } from '@/lib/statements'
import { isMoneyRole } from '@/lib/roles'
import { toCents } from '@/lib/ledger'
import type { ManualPaymentMethod } from '@/types/database'
import { actionSuccess, failedWith, type ActionState } from '@/lib/action-state'

const MANUAL_METHODS: ManualPaymentMethod[] = ['zelle', 'cashapp', 'check', 'cash', 'other']

/**
 * Manual payments: a member reporting money sent outside Stripe, and a
 * treasurer confirming or rejecting it.
 *
 * Nothing here writes a money table. Each action calls one database function
 * from migration 040 with the service client, which checks who is acting,
 * refuses overpayment, keeps the allocations balanced and writes the audit
 * log. The caller's member id is looked up here from their session, never
 * taken from the client.
 */

type Member = { id: string; role: string; family_id: string }

/** The caller's member row in the active family (RLS scopes it). */
async function currentMember(): Promise<Member> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated')

  const { data: member } = await supabase
    .from('members')
    .select('id, role, family_id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) throw new Error('Member not found')
  return member as Member
}

function revalidateFor(reunionId: string, memberId?: string) {
  revalidatePath(`/reunion/${reunionId}/budget`)
  revalidatePath(`/reunion/${reunionId}/signups`)
  revalidatePath(`/reunion/${reunionId}/report`)
  if (memberId) revalidatePath(`/directory/${memberId}`)
}

/**
 * Acknowledges a payment by email, without letting a mail failure undo it.
 * `sendReceipt` dedupes on its own, so calling this twice sends one email.
 */
async function emailReceipt(paymentId: string) {
  try {
    await sendReceipt(paymentId)
  } catch (e) {
    console.error('[Payments] Failed to send receipt:', e instanceof Error ? e.message : e)
  }
}

/** A payment row in the caller's family, or an error. */
async function paymentInFamily(paymentId: string, familyId: string) {
  const { data: payment } = await createServiceClient()
    .from('payments')
    .select('id, payer_member_id, reunion_id, status')
    .eq('id', paymentId)
    .eq('family_id', familyId)
    .maybeSingle()
  if (!payment) throw new Error('Payment not found')
  return payment as { id: string; payer_member_id: string; reunion_id: string; status: string }
}

async function applyManualPayment(
  chargeIds: string[],
  method: ManualPaymentMethod,
  amount: number,
  reunionId: string,
  note?: string,
  reference?: string
) {
  const member = await currentMember()
  if (!MANUAL_METHODS.includes(method)) throw new Error('Pick how the payment was made.')
  if (chargeIds.length === 0) throw new Error('Nothing to pay for.')
  const cents = toCents(amount)
  if (cents <= 0) throw new Error('Report the amount you paid.')

  // The database checks the charges are this member's, still active and not
  // already covered, and refuses an amount larger than what is payable.
  const { error } = await createServiceClient().rpc('create_manual_payment', {
    p_actor: member.id,
    p_payer: member.id,
    p_reunion: reunionId,
    p_charge_ids: chargeIds,
    p_amount_cents: cents,
    p_method: method,
    p_reference: reference?.trim() || null,
    p_note: note?.trim() || null,
  })
  if (error) throw new Error(error.message)
  revalidateFor(reunionId, member.id)
}

async function applyConfirmPayment(paymentId: string, reunionId: string) {
  const member = await currentMember()
  if (!isMoneyRole(member.role)) throw new Error('Only a treasurer or admin can confirm payments.')
  const payment = await paymentInFamily(paymentId, member.family_id)

  const { data: changed, error } = await createServiceClient().rpc('confirm_manual_payment', {
    p_actor: member.id,
    p_payment: paymentId,
  })
  if (error) throw new Error(error.message)
  revalidateFor(reunionId, payment.payer_member_id)

  // The acknowledgement worth sending: the money is agreed, not merely reported.
  if (changed) await emailReceipt(paymentId)
}

async function applyRejectPayment(paymentId: string, reunionId: string, reason: string) {
  const member = await currentMember()
  if (!isMoneyRole(member.role)) throw new Error('Only a treasurer or admin can reject payments.')
  const payment = await paymentInFamily(paymentId, member.family_id)

  const { error } = await createServiceClient().rpc('reject_manual_payment', {
    p_actor: member.id,
    p_payment: paymentId,
    p_reason: reason,
  })
  if (error) throw new Error(error.message)
  revalidateFor(reunionId, payment.payer_member_id)
}

// ---------------------------------------------------------------------------
// The exported actions return their outcome as a value: React strips the
// message off a rejected Server Action in production, and these messages are
// about somebody's money.
// ---------------------------------------------------------------------------

/** A member saying they have paid by Zelle, check, cash or similar. */
export async function reportManualPayment(
  chargeIds: string[],
  method: ManualPaymentMethod,
  amount: number,
  reunionId: string,
  note?: string,
  reference?: string
): Promise<ActionState> {
  try {
    await applyManualPayment(chargeIds, method, amount, reunionId, note, reference)
  } catch (e) {
    return failedWith(e, 'That payment could not be recorded.')
  }
  return actionSuccess('Reported — the treasurer will confirm it.')
}

/** A treasurer vouching that reported money arrived. Emails the member a receipt. */
export async function confirmPayment(paymentId: string, reunionId: string): Promise<ActionState> {
  try {
    await applyConfirmPayment(paymentId, reunionId)
  } catch (e) {
    return failedWith(e, 'That payment could not be confirmed.')
  }
  return actionSuccess('Confirmed, and a receipt has been emailed.')
}

/**
 * A treasurer saying reported money never arrived. The payment is kept, marked
 * rejected with the reason, and the amount goes back on the member's balance.
 */
export async function rejectPayment(
  paymentId: string,
  reunionId: string,
  reason = 'Never arrived'
): Promise<ActionState> {
  try {
    await applyRejectPayment(paymentId, reunionId, reason)
  } catch (e) {
    return failedWith(e, 'That payment could not be rejected.')
  }
  return actionSuccess('Rejected, and the amount is back on their balance.')
}
