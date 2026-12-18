import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { syncCheckoutSession } from '@/lib/payments/stripe-sync'
import { paymentStatusLabel } from '@/lib/payments/status-labels'
import { formatCurrency } from '@/lib/utils'
import type { PaymentStatus } from '@/types/database'
import ReturnStatus from './return-status'

export const dynamic = 'force-dynamic'

/**
 * Where Stripe sends a member after Checkout.
 *
 * Shows what the ledger says, never what the URL implies: session_id is only a
 * key to find the member's own payment (read through RLS). If the payment is
 * still pending, this asks Stripe once through the same idempotent sync the
 * webhook uses, which covers a webhook that is running late; after that the
 * client polls our own status endpoint.
 */
export default async function PaymentReturnPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ session_id?: string }>
}) {
  const { id } = await params
  const { session_id: sessionId } = await searchParams

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: reunion } = await supabase.from('reunions').select('id, name').eq('id', id).single()
  if (!reunion) notFound()

  const { data: member } = await supabase
    .from('members')
    .select('id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const read = () =>
    supabase
      .from('payments')
      .select('id, status, amount_cents, reunion_id')
      .eq('stripe_checkout_session_id', sessionId ?? '')
      .eq('reunion_id', id)
      // The payer's own payment only: RLS also lets the committee read others'.
      .eq('payer_member_id', member.id)
      .maybeSingle()

  let { data: payment } = sessionId ? await read() : { data: null }

  if (payment?.status === 'pending' && sessionId) {
    try {
      await syncCheckoutSession(sessionId, 'system')
      ;({ data: payment } = await read())
    } catch (e) {
      console.error('[Payments] return page sync failed', {
        session: sessionId,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <Card>
        <CardContent className="space-y-6 py-10 text-center">
          {payment && sessionId ? (
            <>
              <p className="text-sm text-muted-foreground">{reunion.name}</p>
              <p className="text-3xl font-bold">
                {formatCurrency(Number(payment.amount_cents) / 100)}
              </p>
              <ReturnStatus
                sessionId={sessionId}
                initialStatus={payment.status as PaymentStatus}
                initialLabel={paymentStatusLabel(payment.status as PaymentStatus).label}
              />
            </>
          ) : (
            <>
              <p className="text-lg font-medium">We couldn&apos;t find that payment.</p>
              <p className="text-muted-foreground">
                If you were charged, it will show on your balance shortly. Nothing has been paid
                twice.
              </p>
            </>
          )}
          <Button asChild size="lg" className="w-full sm:w-auto">
            <Link href={`/reunion/${id}/payments`}>Back to my balance</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
