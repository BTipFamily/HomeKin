'use client'

import { useEffect, useMemo, useState } from 'react'
import { CreditCard, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'

export type PayableCharge = {
  id: string
  description: string
  owedCents: number
  paidCents: number
  reservedCents: number
  payableCents: number
  voided: boolean
}

/**
 * The member's charges with a checkbox on each one that can be paid now, and
 * "Pay selected" / "Pay all". Only charge ids go to the server; the total
 * shown here is for the member's eyes and the server prices it again.
 */
export default function PaySelected({
  reunionId,
  charges,
}: {
  reunionId: string
  charges: PayableCharge[]
}) {
  const payable = charges.filter((c) => c.payableCents > 0)
  const [selected, setSelected] = useState<Set<string>>(() => new Set(payable.map((c) => c.id)))
  const [busy, setBusy] = useState<'selected' | 'all' | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Back from Stripe, some browsers show this page exactly as it was left, with
  // the buttons still waiting for the checkout that was just abandoned.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(null)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])

  const selectedTotal = useMemo(
    () => payable.filter((c) => selected.has(c.id)).reduce((s, c) => s + c.payableCents, 0),
    [payable, selected]
  )
  const allTotal = payable.reduce((s, c) => s + c.payableCents, 0)

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function pay(which: 'selected' | 'all') {
    const chargeIds = which === 'all' ? payable.map((c) => c.id) : [...selected]
    if (chargeIds.length === 0) return
    setBusy(which)
    setError(null)
    try {
      const res = await fetch('/api/payments/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reunionId, chargeIds }),
      })
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
      if (!res.ok || !data.url) throw new Error(data.error ?? 'We could not start the payment.')
      window.location.href = data.url
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We could not start the payment.')
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-lg border">
        {charges.map((c) => {
          const canPay = c.payableCents > 0
          const status = c.voided
            ? 'Cancelled'
            : canPay
              ? `${formatCurrency(c.payableCents / 100)} to pay`
              : c.reservedCents > 0
                ? 'Payment on its way'
                : 'Paid'
          return (
            <li key={c.id}>
              <label
                className={`flex min-h-16 items-center gap-4 px-4 py-3 ${canPay ? 'cursor-pointer' : 'opacity-80'}`}
              >
                <input
                  type="checkbox"
                  // Otherwise Back restores the old ticks on screen but not in
                  // `selected`, and the button charges for something else.
                  autoComplete="off"
                  className="h-6 w-6 shrink-0 accent-primary"
                  checked={canPay && selected.has(c.id)}
                  disabled={!canPay || busy !== null}
                  onChange={() => toggle(c.id)}
                  aria-label={`Pay for ${c.description}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium">{c.description}</span>
                  <span className="block text-sm text-muted-foreground">
                    Owed {formatCurrency(c.owedCents / 100)} · Paid{' '}
                    {formatCurrency(c.paidCents / 100)}
                    {c.reservedCents > 0 && ` · On its way ${formatCurrency(c.reservedCents / 100)}`}
                  </span>
                </span>
                <span className={`text-sm font-semibold ${canPay ? '' : 'text-muted-foreground'}`}>
                  {status}
                </span>
              </label>
            </li>
          )
        })}
      </ul>

      {payable.length > 0 ? (
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button
            size="lg"
            className="h-14 flex-1 text-lg"
            disabled={busy !== null || selected.size === 0}
            onClick={() => pay('selected')}
          >
            {busy === 'selected' ? (
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            ) : (
              <CreditCard className="mr-2 h-5 w-5" />
            )}
            Pay selected · {formatCurrency(selectedTotal / 100)}
          </Button>
          {payable.length > 1 && (
            <Button
              size="lg"
              variant="outline"
              className="h-14 flex-1 text-lg"
              disabled={busy !== null}
              onClick={() => pay('all')}
            >
              {busy === 'all' && <Loader2 className="mr-2 h-5 w-5 animate-spin" />}
              Pay all · {formatCurrency(allTotal / 100)}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-base font-medium text-green-700">You&apos;re all paid up. Thank you!</p>
      )}

      <p className="text-sm text-muted-foreground">
        You&apos;ll pay on Stripe&apos;s secure page by card, Apple Pay or Google Pay.
      </p>
      {error && (
        <p className="rounded-md bg-destructive/10 p-3 text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
