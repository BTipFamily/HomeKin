import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { ArrowLeft, Calendar, DollarSign, Users, CheckCircle, Clock, AlertCircle } from 'lucide-react'
import { formatDate, formatTime, formatCurrency } from '@/lib/utils'
import { alsoOnLabel } from '@/lib/agenda'
import { summarizeBalances } from '@/lib/balance-summary'
import { loadBalances, type LedgerBalance } from '@/lib/ledger'
import PayButton from './pay-button'
import ManualPayForm from './manual-pay-form'

interface SignupsPageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ payment?: string }>
}

export default async function SignupsPage({ params, searchParams }: SignupsPageProps) {
  const { id } = await params
  const { payment } = await searchParams
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: member } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const { data: reunion } = await supabase
    .from('reunions')
    .select('id, name')
    .eq('id', id)
    .single()
  if (!reunion) notFound()

  const { data: reunionEvents } = await supabase
    .from('sub_events')
    .select('id')
    .eq('reunion_id', id)

  const reunionEventIdSet = new Set(reunionEvents?.map((e) => e.id) ?? [])

  const { data: signups } = await supabase
    .from('signups')
    .select('*, sub_event:sub_event_id(id, name, date, time, location_name, cost_per_person)')
    .eq('member_id', member.id)
    .order('created_at')

  const mySignups = signups?.filter((s) => reunionEventIdSet.has(s.sub_event_id)) ?? []

  // What this member owes, from the ledger. Each signup for a billed event has
  // one charge; a cancelled one stays (void) only if money was paid on it.
  const balances = await loadBalances(supabase, { memberId: member.id, reunionId: id })
  const balanceBySignup = new Map(
    balances.filter((b) => b.signup_id).map((b) => [b.signup_id as string, b])
  )

  // From the ledger, not the list prices: group discounts, guests added after
  // paying and refunds all live there. The old figure was cost × headcount, so a
  // family that had paid in full was still shown its whole bill as "Total Owed".
  const summary = summarizeBalances(balances)

  const canManage = isCommitteeRole(member.role)

  // Committee view: every balance in the reunion, with names.
  let allBalances: (LedgerBalance & { memberName: string; eventName: string })[] = []
  if (canManage) {
    const everyone = await loadBalances(supabase, { reunionId: id })
    const memberIds = [...new Set(everyone.map((b) => b.member_id))]
    const { data: people } = memberIds.length
      ? await supabase.from('members').select('id, name').in('id', memberIds)
      : { data: [] as { id: string; name: string }[] }
    const { data: events } = await supabase
      .from('sub_events')
      .select('id, name')
      .eq('reunion_id', id)
    const nameOf = new Map((people ?? []).map((p) => [p.id as string, p.name as string]))
    const eventOf = new Map((events ?? []).map((e) => [e.id as string, e.name as string]))
    const order: Record<string, number> = { pending_confirmation: 0, unpaid: 1, partially_paid: 2, paid: 3 }
    allBalances = everyone
      .map((b) => ({
        ...b,
        memberName: nameOf.get(b.member_id) ?? 'Unknown',
        eventName: b.sub_event_id ? (eventOf.get(b.sub_event_id) ?? b.description) : b.description,
      }))
      .sort((a, b) => order[a.status] - order[b.status] || a.memberName.localeCompare(b.memberName))
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Button variant="ghost" size="sm" asChild className="mb-4 -ml-2">
        <Link href={`/reunion/${id}`}>
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          {reunion.name}
        </Link>
      </Button>

      <h1 className="mb-6 text-2xl font-bold">My Signups & Balance</h1>

      {payment === 'success' && (
        <div className="mb-6 flex items-center gap-2 rounded-md bg-success/10 px-4 py-3 text-success-foreground">
          <CheckCircle className="h-4 w-4 shrink-0" />
          <span className="text-sm font-medium">Payment received! Your balance will update shortly.</span>
        </div>
      )}
      {payment === 'cancelled' && (
        <div className="mb-6 flex items-center gap-2 rounded-md bg-warning/10 px-4 py-3 text-warning-foreground">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="text-sm">Payment was cancelled.</span>
        </div>
      )}

      {mySignups.length === 0 ? (
        <Card className="mb-8">
          <CardContent className="py-10 text-center text-muted-foreground">
            <Calendar className="mx-auto mb-3 h-10 w-10 opacity-30" />
            <p>You haven't signed up for any events yet.</p>
            <Button asChild className="mt-4" variant="outline" size="sm">
              <Link href={`/reunion/${id}/events`}>Browse events</Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="mb-8 space-y-4">
          {mySignups.map((signup) => {
            const event = (signup as any).sub_event
            if (!event) return null
            const balance = balanceBySignup.get(signup.id)
            // What this signup is actually billed, discounts included. Falls back
            // to the list price only before a balance exists.
            const subtotal = balance
              ? Number(balance.amount_owed)
              : event.cost_per_person * signup.headcount
            const perPerson = signup.headcount > 0 ? subtotal / signup.headcount : 0

            return (
              <Card key={signup.id}>
                <CardContent className="pt-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold">{event.name}</p>
                        <Badge variant={signup.status === 'confirmed' ? 'default' : 'outline'} className="text-xs">
                          {signup.status}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        {formatDate(event.date)}
                        {alsoOnLabel(event) && `, ${alsoOnLabel(event)}`}
                        {event.time && ` · ${formatTime(event.time)}`}
                      </p>
                      <p className="mt-1 text-sm">
                        <Users className="mr-1 h-3.5 w-3.5 inline" />
                        {signup.headcount} {signup.headcount === 1 ? 'person' : 'people'}
                        {signup.guest_names && (
                          <span className="text-muted-foreground"> ({signup.guest_names})</span>
                        )}
                      </p>
                    </div>
                    {subtotal > 0 && (
                      <div className="text-right shrink-0">
                        <p className="font-semibold">{formatCurrency(subtotal)}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatCurrency(perPerson)} × {signup.headcount}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Balance / payment status */}
                  {balance && (Number(balance.amount_owed) > 0 || Number(balance.amount_paid) > 0) && (
                    <div className="mt-3 rounded-md border p-3">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-sm font-medium">Payment</span>
                        <BalanceStatusBadge status={balance.status} />
                      </div>
                      <p className="mb-2 text-xs text-muted-foreground">
                        Paid {formatCurrency(balance.amount_paid)} of{' '}
                        {formatCurrency(balance.amount_owed)}
                        {balance.amount_owed - balance.amount_paid > 0 && (
                          <>
                            {' '}
                            &middot;{' '}
                            <span className="font-medium text-foreground">
                              {formatCurrency(balance.amount_owed - balance.amount_paid)} still due
                            </span>
                          </>
                        )}
                      </p>
                      {/* Payable, not owed-minus-paid: money already on its way
                          (a reported payment, an open checkout) is not asked for twice. */}
                      {balance.amount_payable > 0 && (
                        <div className="space-y-2">
                          <PayButton reunionId={id} chargeIds={[balance.id]} />
                          <ManualPayForm
                            chargeIds={[balance.id]}
                            reunionId={id}
                            outstanding={balance.amount_payable}
                          />
                        </div>
                      )}
                      {balance.status === 'pending_confirmation' && (
                        <p className="text-xs text-muted-foreground">
                          A payment is on its way: either one you reported, waiting for the
                          treasurer to confirm it, or a bank transfer still clearing.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-3">
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/reunion/${id}/events/${signup.sub_event_id}`}>
                        Manage signup
                      </Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )
          })}

          {(summary.owed > 0 || summary.paid > 0) && (
            <Card
              className={
                summary.outstanding > 0
                  ? 'border-primary/20 bg-primary/5'
                  : 'border-success-border bg-success-surface'
              }
            >
              <CardContent className="py-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    {summary.outstanding > 0 ? (
                      <DollarSign className="h-4 w-4 text-primary" aria-hidden />
                    ) : (
                      <CheckCircle className="h-4 w-4 text-success-foreground" aria-hidden />
                    )}
                    <span className="font-medium">
                      {summary.outstanding > 0 ? 'Still to pay' : 'All paid up'}
                    </span>
                  </div>
                  <span
                    className={`text-xl font-bold ${
                      summary.outstanding > 0 ? 'text-primary' : 'text-success-foreground'
                    }`}
                  >
                    {formatCurrency(summary.outstanding)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Paid {formatCurrency(summary.paid)} of {formatCurrency(summary.owed)}
                  {summary.unattachedOwed > 0 && (
                    <>
                      {' '}
                      &middot; includes {formatCurrency(summary.unattachedOwed)} not tied to an
                      event
                    </>
                  )}
                </p>
                {summary.awaitingConfirmation && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    A payment you reported is not counted until the treasurer confirms it.
                  </p>
                )}
                {summary.credit > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    You have paid {formatCurrency(summary.credit)} more than you owe — ask the
                    committee about a refund.
                  </p>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Committee: pending confirmations + all balances */}
      {canManage && allBalances.length > 0 && (
        <div>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold">All Balances (Committee)</h2>
            <div className="flex gap-2">
              <Button asChild size="sm" variant="outline">
                <Link href={`/reunion/${id}/budget`}>Payments</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href={`/reunion/${id}/report`}>Report</Link>
              </Button>
            </div>
          </div>
          <Card>
            <CardContent className="pt-4">
              <div className="divide-y">
                {allBalances.map((b) => {
                  return (
                    <div key={b.id} className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="text-sm font-medium">{b.memberName}</p>
                        <p className="text-xs text-muted-foreground">
                          {b.eventName}
                          {b.voided && ' · cancelled'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm">{formatCurrency(b.amount_owed)}</span>
                        <BalanceStatusBadge status={b.status} />
                        {b.status === 'pending_confirmation' && (
                          <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                            {/* Confirming is now per payment, not per balance,
                                so it happens where the payments are listed. */}
                            <Link href={`/reunion/${id}/budget`}>Review</Link>
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}

function BalanceStatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    unpaid: { label: 'Unpaid', className: 'border-danger-border bg-danger-surface text-danger-foreground' },
    pending_confirmation: { label: 'Pending', className: 'border-warning-border text-warning-foreground bg-warning-surface' },
    partially_paid: { label: 'Partial', className: 'border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950' },
    paid: { label: 'Paid', className: 'border-success-border text-success-foreground bg-success-surface' },
  }
  const config = map[status] ?? { label: status, className: '' }
  return (
    <Badge variant="outline" className={`text-xs ${config.className}`}>
      {config.label}
    </Badge>
  )
}
