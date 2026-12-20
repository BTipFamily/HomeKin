import { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { paymentStatusLabel } from '@/lib/payments/status-labels'
import type { PaymentStatus } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET ?session_id=…: where the signed-in member's own payment for that
 * Checkout Session stands, from the database only. Polled by the return page,
 * which has already asked Stripe once on load; after that the webhook moves
 * the payment. The session id is only a key to look up the caller's own
 * payment, never evidence that anything was paid.
 */
export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get('session_id')
  if (!sessionId) return Response.json({ error: 'Missing session' }, { status: 400 })

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'Please sign in again.' }, { status: 401 })

  const { data: member } = await supabase
    .from('members')
    .select('id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) return Response.json({ error: 'Payment not found' }, { status: 404 })

  // The payer's own payment only: RLS also lets the committee read others'.
  const { data: payment } = await supabase
    .from('payments')
    .select('status')
    .eq('stripe_checkout_session_id', sessionId)
    .eq('payer_member_id', member.id)
    .maybeSingle()
  if (!payment) return Response.json({ error: 'Payment not found' }, { status: 404 })

  const status = payment.status as PaymentStatus
  return Response.json({ status, ...paymentStatusLabel(status) })
}
