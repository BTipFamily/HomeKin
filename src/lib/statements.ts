// Assembling and sending the emails that tell a member where they stand.
//
// Deliberately not a 'use server' module. Everything here takes a member id and
// emails that member, so exposing it as a server action would hand any signed-in
// user a way to send mail as the app on anyone else's behalf. It is imported by
// server actions and route handlers only.
//
// Nothing here throws. A mail provider having a bad day must not roll back the
// signup or the payment that triggered the email — the same posture as
// `createAnnouncement`. Callers get a result they can report and otherwise
// carry on.

import { sendEmail, type EmailResult } from '@/lib/email'
import {
  buildMemberHistory,
  summarizeHistory,
  type HistoryBalance,
  type HistoryEntry,
  type HistoryEvent,
  type HistoryPayment,
  type HistoryReunion,
  type HistorySignup,
} from '@/lib/member-history'
import {
  buildSchedule,
  scheduleTotals,
  type Deadline,
  type Instalment,
} from '@/lib/payment-schedule'
import { receiptHtml, receiptSubject } from '@/lib/reminder-email'
import {
  statementHtml,
  statementSubject,
  type StatementLine,
  type StatementTotals,
} from '@/lib/statement-email'
import { createServiceClient } from '@/lib/supabase/server'
import { withFamilyParam } from '@/lib/family'
import { fromCents, loadBalances, loadPaymentLines, sumBalances } from '@/lib/ledger'

/** The family's slug, for the `?f=` that lands an emailed link in the right family. */
export async function familySlugFor(familyId: string | null | undefined): Promise<string | null> {
  if (!familyId) return null
  const { data } = await createServiceClient()
    .from('families')
    .select('slug')
    .eq('id', familyId)
    .maybeSingle()
  return (data?.slug as string | undefined) ?? null
}

/**
 * Today as 'YYYY-MM-DD', in UTC.
 *
 * UTC rather than the server's local zone so that a deadline behaves the same
 * whether the code runs on a laptop, a Vercel function in Washington, or the
 * cron. A reunion committee setting a date does not care about the hour.
 */
export function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export function appOrigin(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
}

/** Everything the statement needs, in one round of queries. */
async function loadStatement(memberId: string, reunionId: string) {
  const service = createServiceClient()

  const [{ data: member }, { data: reunion }, { data: events }] = await Promise.all([
    service.from('members').select('id, name, email, family_id').eq('id', memberId).maybeSingle(),
    service.from('reunions').select('id, name, year, family_id').eq('id', reunionId).maybeSingle(),
    service.from('sub_events').select('id, reunion_id, name, date').eq('reunion_id', reunionId),
  ])

  if (!member || !reunion) return null
  // Never build one family's statement for a member of another.
  if (member.family_id !== reunion.family_id) return null

  const eventIds = ((events ?? []) as { id: string }[]).map((e) => e.id)

  const [{ data: signups }, balances, { data: deadlines }] =
    await Promise.all([
      eventIds.length > 0
        ? service
            .from('signups')
            .select('sub_event_id, headcount, status, created_at')
            .eq('member_id', memberId)
            .in('sub_event_id', eventIds)
        : Promise.resolve({ data: [] }),
      loadBalances(service, {
        familyId: member.family_id as string,
        memberId,
        reunionId,
      }),
      eventIds.length > 0
        ? service
            .from('event_deadlines')
            .select(
              'id, sub_event_id, label, due_date, amount_type, amount_value, reminder_offsets, sort_order'
            )
            .in('sub_event_id', eventIds)
        : Promise.resolve({ data: [] }),
    ])

  return {
    member: member as { id: string; name: string; email: string },
    reunion: reunion as HistoryReunion,
    familySlug: await familySlugFor(reunion.family_id as string),
    events: (events ?? []) as HistoryEvent[],
    signups: (signups ?? []) as HistorySignup[],
    balances: balances as HistoryBalance[],
    payments: (await loadPaymentLines(
      service,
      balances.map((b) => b.id)
    )) as HistoryPayment[],
    deadlines: (deadlines ?? []) as (Deadline & { sub_event_id: string })[],
  }
}

/** Groups checkpoints by the event they belong to. */
export function deadlinesByEvent(
  deadlines: (Deadline & { sub_event_id: string })[]
): Map<string, Deadline[]> {
  const grouped = new Map<string, Deadline[]>()
  for (const deadline of deadlines) {
    const list = grouped.get(deadline.sub_event_id) ?? []
    list.push(deadline)
    grouped.set(deadline.sub_event_id, list)
  }
  return grouped
}

/**
 * Expands one history entry into its instalments.
 *
 * A general-fund balance has no event and therefore no checkpoints, so it
 * falls through to the single implicit instalment.
 */
export function scheduleForEntry(
  entry: HistoryEntry,
  byEvent: Map<string, Deadline[]>,
  asOf: string
): Instalment[] {
  return buildSchedule({
    amountOwed: entry.amountOwed,
    amountPaid: entry.amountPaid,
    headcount: entry.headcount ?? 1,
    deadlines: entry.eventId ? (byEvent.get(entry.eventId) ?? []) : [],
    asOf,
    fallbackDueDate: entry.eventDate,
  })
}

export type StatementData = {
  memberName: string
  memberEmail: string
  reunionName: string
  /** For the `?f=` on emailed links. */
  familySlug: string | null
  lines: StatementLine[]
  totals: StatementTotals
}

/**
 * The statement as data, separately from sending it.
 *
 * Split out so the report and any future preview can show exactly what the
 * member was emailed, rather than a second implementation that drifts.
 */
export async function buildStatement(
  memberId: string,
  reunionId: string,
  asOf = today()
): Promise<StatementData | null> {
  const loaded = await loadStatement(memberId, reunionId)
  if (!loaded) return null

  const entries = buildMemberHistory({
    signups: loaded.signups,
    balances: loaded.balances,
    payments: loaded.payments,
    events: loaded.events,
    reunions: [loaded.reunion],
  }).filter((entry) => entry.reunionId === reunionId)

  if (entries.length === 0) return null

  const byEvent = deadlinesByEvent(loaded.deadlines)
  const lines: StatementLine[] = entries.map((entry) => ({
    eventName: entry.eventName,
    eventDate: entry.eventDate,
    headcount: entry.headcount,
    amountOwed: entry.amountOwed,
    amountPaid: entry.amountPaid,
    outstanding: entry.outstanding,
    credit: entry.credit,
    instalments: scheduleForEntry(entry, byEvent, asOf),
  }))

  const base = summarizeHistory(entries)
  const perEvent = lines.map((line) => scheduleTotals(line.instalments))
  const round = (n: number) => Math.round(n * 100) / 100

  return {
    memberName: loaded.member.name,
    memberEmail: loaded.member.email,
    reunionName: loaded.reunion.name,
    familySlug: loaded.familySlug,
    lines,
    totals: {
      totalOwed: base.totalOwed,
      totalPaid: base.totalPaid,
      totalOutstanding: base.totalOutstanding,
      totalCredit: base.totalCredit,
      dueNow: round(perEvent.reduce((sum, t) => sum + t.dueNow, 0)),
      overdue: round(perEvent.reduce((sum, t) => sum + t.overdue, 0)),
    },
  }
}

/**
 * Emails a member their statement for one reunion.
 *
 * Returns `not_configured` untouched when SMTP is unset, so a developer running
 * locally without credentials sees the stub log rather than a false success.
 */
export async function sendStatement(memberId: string, reunionId: string): Promise<EmailResult> {
  const statement = await buildStatement(memberId, reunionId)
  if (!statement) return { sent: false, reason: 'failed', detail: 'Nothing to report' }

  const result = await sendEmail({
    to: statement.memberEmail,
    subject: statementSubject(statement.reunionName, statement.totals),
    html: statementHtml({
      memberName: statement.memberName,
      reunionName: statement.reunionName,
      lines: statement.lines,
      totals: statement.totals,
      payUrl: withFamilyParam(`${appOrigin()}/reunion/${reunionId}/signups`, statement.familySlug),
    }),
  })

  if (result.sent) {
    await createServiceClient()
      .from('email_sends')
      .insert({ kind: 'statement', member_id: memberId, reunion_id: reunionId })
  }

  return result
}

/**
 * Acknowledges a payment.
 *
 * The `email_sends` insert comes first and its unique index is the guard: a
 * Stripe webhook redelivery, or a committee member double-clicking Confirm,
 * hits a 23505 and stops before a second email goes out. Sending first and
 * logging afterwards would leave that race open.
 */
export async function sendReceipt(paymentId: string): Promise<EmailResult> {
  const service = createServiceClient()

  const { data: payment } = await service
    .from('payments')
    .select(
      'id, payer_member_id, reunion_id, amount_cents, method, status, paid_at, created_at, stripe_payment_method, family_id'
    )
    .eq('id', paymentId)
    .maybeSingle()

  if (!payment) return { sent: false, reason: 'failed', detail: 'Payment not found' }

  // Only money that has arrived is acknowledged. A member who has just reported
  // a Zelle transfer does not need an email repeating what they typed, and
  // telling them it "arrived" before the treasurer agrees would be a lie.
  // Refunds have their own rows and are never acknowledged here.
  if (payment.status !== 'succeeded') {
    return { sent: false, reason: 'failed', detail: 'Payment has not succeeded' }
  }

  const { error: logError } = await service.from('email_sends').insert({
    kind: 'payment_receipt',
    member_id: payment.payer_member_id as string,
    reunion_id: payment.reunion_id as string,
    payment_id: payment.id as string,
  })

  // 23505 is the unique index doing its job: this receipt has already gone out.
  if (logError) {
    if (logError.code === '23505') {
      return { sent: false, reason: 'failed', detail: 'Receipt already sent' }
    }
    return { sent: false, reason: 'failed', detail: logError.message }
  }

  // What this payment paid for, and where those charges now stand.
  const { data: allocations } = await service
    .from('payment_allocations')
    .select('charge_id')
    .eq('payment_id', paymentId)
    .is('refund_id', null)
  const chargeIds = ((allocations ?? []) as { charge_id: string }[]).map((a) => a.charge_id)

  const [{ data: member }, { data: reunion }, charges] = await Promise.all([
    service.from('members').select('name, email').eq('id', payment.payer_member_id).maybeSingle(),
    service.from('reunions').select('name').eq('id', payment.reunion_id).maybeSingle(),
    loadBalances(service, {
      familyId: payment.family_id as string,
      chargeIds,
      hideEmptyVoids: false,
    }),
  ])

  if (!member || !reunion) {
    return { sent: false, reason: 'failed', detail: 'Member or reunion not found' }
  }

  const eventIds = [...new Set(charges.map((c) => c.sub_event_id).filter(Boolean))] as string[]
  const { data: events } = eventIds.length
    ? await service.from('sub_events').select('id, name').in('id', eventIds)
    : { data: [] as { id: string; name: string }[] }
  const eventName = new Map(
    ((events ?? []) as { id: string; name: string }[]).map((e) => [e.id, e.name])
  )
  const names = charges.map((c) =>
    c.sub_event_id ? (eventName.get(c.sub_event_id) ?? c.description) : c.description
  )
  const { owed, paid } = sumBalances(charges)

  const input = {
    memberName: member.name as string,
    reunionName: reunion.name as string,
    eventName: names.join(', ') || 'General Fund',
    amount: fromCents(payment.amount_cents as number),
    method: payment.method as string,
    stripePaymentMethod: payment.stripe_payment_method as string | null,
    paidAt: ((payment.paid_at ?? payment.created_at) as string).slice(0, 10),
    // The ledger already counts this payment, so the difference is what
    // genuinely remains on the things it paid for.
    remaining: Math.max(Math.round((owed - paid) * 100) / 100, 0),
    payUrl: withFamilyParam(
      `${appOrigin()}/reunion/${payment.reunion_id}/signups`,
      await familySlugFor(payment.family_id as string)
    ),
  }

  return sendEmail({
    to: member.email as string,
    subject: receiptSubject(input),
    html: receiptHtml(input),
  })
}
