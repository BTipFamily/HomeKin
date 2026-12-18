import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { loadBalances } from '@/lib/ledger'
import { releaseCheckout } from '@/lib/payments/stripe-sync'
import { paymentStatusLabel } from '@/lib/payments/status-labels'
import { formatPaymentMethod } from '@/lib/stripe-payment-method'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { PaymentStatus } from '@/types/database'
import PaySelected from './pay-selected'

export const dynamic = 'force-dynamic'

type HistoryRow = {
  id: string
  method: string
  amount_cents: number
  status: PaymentStatus
  paid_at: string | null
  created_at: string
  stripe_payment_method: string | null
  refunds: { amount_cents: number; status: string }[] | null
}

const TONE: Record<string, string> = {
  good: 'border-transparent bg-green-600 text-white',
  waiting: 'border-transparent bg-amber-500 text-white',
  bad: 'border-transparent bg-destructive text-white',
  neutral: '',
}

/**
 * A member's own balance for one reunion: what is owed, paid and on its way,
 * charge by charge, with "Pay selected" and "Pay all", and every payment they
 * have made in plain words.
 */
export default async function MyBalancePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ canceled?: string }>
}) {
  const { id } = await params
  const { canceled } = await searchParams

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: member } = await supabase
    .from('members')
    .select('id, family_id')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const { data: reunion } = await supabase.from('reunions').select('id, name').eq('id', id).single()
  if (!reunion) notFound()

  // Back from Stripe's "back" link: let go of that checkout now, rather than
  // when the session expires, so the charges can be paid another way. Only the
  // member's own pending payment, and Stripe is asked what really happened.
  if (canceled) {
    try {
      await releaseCheckout(canceled, member.id)
    } catch (e) {
      console.error('[Payments] release after cancel failed', {
        payment: canceled,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const [balances, { data: history }] = await Promise.all([
    loadBalances(supabase, { familyId: member.family_id, reunionId: id, memberId: member.id }),
    supabase
      .from('payments')
      .select(
        'id, method, amount_cents, status, paid_at, created_at, stripe_payment_method, refunds(amount_cents, status)'
      )
      .eq('payer_member_id', member.id)
      .eq('reunion_id', id)
      // An abandoned checkout is not something the member did; leave it out.
      .neq('status', 'canceled')
      .order('created_at', { ascending: false }),
  ])

  const cents = (n: number) => Math.round(n * 100)
  const owed = balances.reduce((s, b) => s + cents(b.amount_owed), 0)
  const paid = balances.reduce((s, b) => s + cents(b.amount_paid), 0)
  const reserved = balances.reduce((s, b) => s + cents(b.amount_reserved), 0)
  const payable = balances.reduce((s, b) => s + cents(b.amount_payable), 0)
  const credit = balances.reduce((s, b) => s + Math.max(cents(b.amount_paid - b.amount_owed), 0), 0)

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <div>
        <h1 className="text-3xl font-bold">My balance</h1>
        <p className="text-muted-foreground">{reunion.name}</p>
      </div>

      {canceled && (
        <p className="rounded-lg border bg-muted/40 p-4">
          No payment was made. You can try again whenever you are ready.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Owed', owed],
          ['Paid', paid],
          ['On its way', reserved],
          ['Still to pay', payable],
        ].map(([label, value]) => (
          <Card key={label as string}>
            <CardContent className="py-4">
              <p className="text-sm text-muted-foreground">{label}</p>
              <p className="text-2xl font-bold">{formatCurrency((value as number) / 100)}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {credit > 0 && (
        <p className="rounded-lg border border-green-600/40 bg-green-600/10 p-4">
          You have a credit of <strong>{formatCurrency(credit / 100)}</strong> from something you
          cancelled. The treasurer will refund it or put it toward another event.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>What you owe</CardTitle>
        </CardHeader>
        <CardContent>
          {balances.length === 0 ? (
            <p className="text-muted-foreground">
              Nothing to pay. Sign up for an event and its cost will appear here.
            </p>
          ) : (
            <PaySelected
              reunionId={id}
              charges={balances.map((b) => ({
                id: b.id,
                description: b.description,
                owedCents: cents(b.amount_owed),
                paidCents: cents(b.amount_paid),
                reservedCents: cents(b.amount_reserved),
                payableCents: cents(b.amount_payable),
                voided: b.voided,
              }))}
            />
          )}
          <p className="mt-6 text-sm text-muted-foreground">
            Paid by Zelle, Cash App, check or cash?{' '}
            <Link href={`/reunion/${id}/signups`} className="underline">
              Tell the treasurer on Signups &amp; Pay
            </Link>
            .
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your payments</CardTitle>
        </CardHeader>
        <CardContent>
          {(history ?? []).length === 0 ? (
            <p className="text-muted-foreground">No payments yet.</p>
          ) : (
            <ul className="divide-y">
              {((history ?? []) as HistoryRow[]).map((p) => {
                const { label, tone } = paymentStatusLabel(p.status)
                const refunded = (p.refunds ?? [])
                  .filter((r) => r.status === 'succeeded')
                  .reduce((s, r) => s + Number(r.amount_cents), 0)
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div>
                      <p className="font-medium">
                        {formatCurrency(Number(p.amount_cents) / 100)} ·{' '}
                        {formatPaymentMethod(p.method, p.stripe_payment_method)}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {formatDate((p.paid_at ?? p.created_at).slice(0, 10))}
                        {refunded > 0 && ` · ${formatCurrency(refunded / 100)} refunded`}
                      </p>
                    </div>
                    <Badge variant="outline" className={TONE[tone]}>
                      {label}
                    </Badge>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <p className="text-sm text-muted-foreground">
        Refunds: in full until 14 days before an event; after that, at the committee&apos;s
        discretion. Stripe&apos;s card processing fee is not returned on a refund.
      </p>
    </div>
  )
}
