// Reading the payments ledger (migration 040) in the shapes the pages use.
//
// The database keeps money in cents across four tables: charges (what is
// owed), payments (attempts to pay), payment_allocations (which payment paid
// which charge, negative rows for refunds) and refunds. The views
// charge_balances and member_reunion_balances do the arithmetic.
//
// Most of the app was written against one "balance" per member per event, in
// dollars, with payments hanging off it. This module is the one place that
// turns the ledger back into that: a charge becomes a LedgerBalance, and each
// allocation becomes a LedgerPayment against it. Cents become dollars here and
// nowhere else, so a page never has to know which unit a column is in.
//
// Read-only. Every write goes through the database functions in 040, called
// from server actions and route handlers with the service client.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { PaymentMethod, PaymentStatus } from '@/types/database'

/** The four states a page shows for something owed. Derived, never stored. */
export type BalanceStatus = 'unpaid' | 'partially_paid' | 'paid' | 'pending_confirmation'

/** What a member owes for one event (or the general fund), in dollars. */
export type LedgerBalance = {
  /** The charge id. */
  id: string
  member_id: string
  reunion_id: string
  sub_event_id: string | null
  /** The signup this charge bills, while it exists. */
  signup_id: string | null
  kind: 'event' | 'general_fund' | 'adjustment'
  description: string
  /** Zero on a void charge: a cancelled signup owes nothing. */
  amount_owed: number
  amount_paid: number
  /** Held by payments still in flight: an unconfirmed report, an open checkout, a settling bank debit. */
  amount_reserved: number
  /** What can still be paid now: owed minus paid minus reserved, floored at zero. */
  amount_payable: number
  voided: boolean
  status: BalanceStatus
}

/**
 * One payment's share of one charge, in dollars. A payment spread over two
 * events appears twice, once per charge; a refund appears as a negative line.
 */
export type LedgerPayment = {
  /** The payment id (shared by every line of one payment). */
  id: string
  /** The charge id this line pays. */
  balance_id: string
  member_id: string
  reunion_id: string
  amount: number
  method: PaymentMethod
  /** 'confirmed' once the money counts as paid, 'pending' while it waits. */
  status: 'pending' | 'confirmed'
  /** The payment's own status, for screens that need the detail. */
  payment_status: PaymentStatus
  paid_at: string
  note: string | null
  stripe_payment_method: string | null
  is_refund: boolean
}

export const PAID_STATUSES: PaymentStatus[] = ['succeeded', 'partially_refunded', 'refunded', 'disputed']
export const IN_FLIGHT_STATUSES: PaymentStatus[] = ['pending', 'processing', 'pending_confirmation']

export function fromCents(cents: number | string | null | undefined): number {
  return Math.round(Number(cents ?? 0)) / 100
}

/** Dollars typed into a form, as whole cents. Throws on anything that is not money. */
export function toCents(dollars: unknown, label = 'The amount'): number {
  const value = Number(dollars)
  if (!Number.isFinite(value)) throw new Error(`${label} must be a number.`)
  return Math.round(value * 100)
}

export function deriveBalanceStatus(b: {
  amount_owed: number
  amount_paid: number
  amount_reserved: number
}): BalanceStatus {
  if (b.amount_paid >= b.amount_owed) return 'paid'
  if (b.amount_reserved > 0) return 'pending_confirmation'
  if (b.amount_paid > 0) return 'partially_paid'
  return 'unpaid'
}

type ChargeBalanceRow = {
  charge_id: string
  reunion_id: string
  payer_member_id: string
  sub_event_id: string | null
  signup_id: string | null
  kind: LedgerBalance['kind']
  description: string
  amount_cents: number
  status: 'active' | 'void'
  paid_cents: number
  reserved_cents: number
  payable_cents: number
}

const CHARGE_BALANCE_COLUMNS =
  'charge_id, reunion_id, payer_member_id, sub_event_id, signup_id, kind, description, amount_cents, status, paid_cents, reserved_cents, payable_cents'

function toBalance(row: ChargeBalanceRow): LedgerBalance {
  const voided = row.status !== 'active'
  const owed = voided ? 0 : fromCents(row.amount_cents)
  const balance = {
    id: row.charge_id,
    member_id: row.payer_member_id,
    reunion_id: row.reunion_id,
    sub_event_id: row.sub_event_id,
    signup_id: row.signup_id,
    kind: row.kind,
    description: row.description,
    amount_owed: owed,
    amount_paid: fromCents(row.paid_cents),
    amount_reserved: fromCents(row.reserved_cents),
    amount_payable: fromCents(row.payable_cents),
    voided,
  }
  return { ...balance, status: deriveBalanceStatus(balance) }
}

export type BalanceFilter = {
  /** Always pass this with the service client, which sees every family. */
  familyId?: string
  reunionId?: string
  memberId?: string
  memberIds?: string[]
  subEventId?: string
  subEventIds?: string[]
  chargeIds?: string[]
  /**
   * Leave out void charges nobody paid anything on. On by default: a cancelled
   * free signup is noise, but a cancelled paid one is a credit worth showing.
   */
  hideEmptyVoids?: boolean
}

/**
 * Charges with what has been paid against them. RLS applies with the user
 * client (a member sees their own; committee sees the family's); pass the
 * service client only where the caller has already checked who may look, and
 * then always filter by family.
 */
export async function loadBalances(
  client: SupabaseClient,
  filter: BalanceFilter
): Promise<LedgerBalance[]> {
  let query = client.from('charge_balances').select(CHARGE_BALANCE_COLUMNS)
  if (filter.familyId) query = query.eq('family_id', filter.familyId)
  if (filter.reunionId) query = query.eq('reunion_id', filter.reunionId)
  if (filter.memberId) query = query.eq('payer_member_id', filter.memberId)
  if (filter.memberIds) query = query.in('payer_member_id', filter.memberIds)
  if (filter.subEventId) query = query.eq('sub_event_id', filter.subEventId)
  if (filter.subEventIds) query = query.in('sub_event_id', filter.subEventIds)
  if (filter.chargeIds) query = query.in('charge_id', filter.chargeIds)
  const { data, error } = await query.order('created_at')
  if (error) throw new Error(error.message)

  const hideEmptyVoids = filter.hideEmptyVoids ?? true
  return ((data ?? []) as ChargeBalanceRow[])
    .filter(
      (row) =>
        !(
          hideEmptyVoids &&
          row.status !== 'active' &&
          Number(row.paid_cents) === 0 &&
          Number(row.reserved_cents) === 0
        )
    )
    .map(toBalance)
}

type AllocationRow = {
  charge_id: string
  amount_cents: number
  refund_id: string | null
  created_at: string
  payment: {
    id: string
    payer_member_id: string
    reunion_id: string
    method: PaymentMethod
    status: PaymentStatus
    paid_at: string | null
    created_at: string
    note: string | null
    stripe_payment_method: string | null
  } | null
}

/**
 * Every payment line against the given charges. Payments that came to nothing
 * (failed, cancelled, rejected) and checkouts nobody finished are left out:
 * they never moved money, and the audit log keeps the history.
 */
export async function loadPaymentLines(
  client: SupabaseClient,
  chargeIds: string[]
): Promise<LedgerPayment[]> {
  if (chargeIds.length === 0) return []
  const { data, error } = await client
    .from('payment_allocations')
    .select(
      'charge_id, amount_cents, refund_id, created_at, payment:payments!inner(id, payer_member_id, reunion_id, method, status, paid_at, created_at, note, stripe_payment_method)'
    )
    .in('charge_id', chargeIds)
    .order('created_at')
  if (error) throw new Error(error.message)

  const lines: LedgerPayment[] = []
  for (const row of (data ?? []) as unknown as AllocationRow[]) {
    const p = row.payment
    if (!p) continue
    const paid = PAID_STATUSES.includes(p.status)
    const reported = p.status === 'pending_confirmation' || p.status === 'processing'
    if (!paid && !reported) continue
    const isRefund = row.refund_id !== null
    lines.push({
      id: p.id,
      balance_id: row.charge_id,
      member_id: p.payer_member_id,
      reunion_id: p.reunion_id,
      amount: fromCents(row.amount_cents),
      method: p.method,
      status: paid ? 'confirmed' : 'pending',
      payment_status: p.status,
      paid_at: isRefund ? row.created_at : (p.paid_at ?? p.created_at),
      note: isRefund ? 'Refund' : p.note,
      stripe_payment_method: p.stripe_payment_method,
      is_refund: isRefund,
    })
  }
  return lines
}

/** Owed and paid in dollars across a set of balances, summed in cents. */
export function sumBalances(balances: Pick<LedgerBalance, 'amount_owed' | 'amount_paid'>[]) {
  let owed = 0
  let paid = 0
  for (const b of balances) {
    owed += Math.round(b.amount_owed * 100)
    paid += Math.round(b.amount_paid * 100)
  }
  return { owed: owed / 100, paid: paid / 100 }
}
