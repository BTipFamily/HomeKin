'use client'

import { useEffect, useState } from 'react'
import { CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react'
import type { PaymentStatus } from '@/types/database'

const POLL_MS = 3000
const GIVE_UP_MS = 60_000

/**
 * The payment's status, kept current while it is still being confirmed: our
 * own status endpoint every three seconds for up to a minute.
 */
export default function ReturnStatus({
  sessionId,
  initialStatus,
  initialLabel,
}: {
  sessionId: string
  initialStatus: PaymentStatus
  initialLabel: string
}) {
  const [status, setStatus] = useState(initialStatus)
  const [label, setLabel] = useState(initialLabel)
  const [gaveUp, setGaveUp] = useState(false)

  useEffect(() => {
    if (status !== 'pending') return
    const started = Date.now()
    const timer = setInterval(async () => {
      if (Date.now() - started > GIVE_UP_MS) {
        clearInterval(timer)
        setGaveUp(true)
        return
      }
      try {
        const res = await fetch(
          `/api/payments/status?session_id=${encodeURIComponent(sessionId)}`,
          { cache: 'no-store' }
        )
        if (!res.ok) return
        const data = (await res.json()) as { status: PaymentStatus; label: string }
        setStatus(data.status)
        setLabel(data.label)
      } catch {
        // A dropped request; the next tick tries again.
      }
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [status, sessionId])

  if (status === 'pending') {
    return (
      <div className="space-y-2" role="status" aria-live="polite">
        <Loader2 className="mx-auto h-10 w-10 animate-spin text-muted-foreground" />
        <p className="text-xl font-semibold">Confirming your payment…</p>
        <p className="text-muted-foreground">
          {gaveUp
            ? 'This is taking longer than usual. You can leave this page; your balance will update on its own once Stripe confirms.'
            : 'This usually takes a few seconds. Please keep this page open.'}
        </p>
      </div>
    )
  }

  const good = status === 'succeeded'
  const waiting = status === 'processing'
  const Icon = good ? CheckCircle2 : waiting ? Clock : XCircle
  return (
    <div className="space-y-2" role="status" aria-live="polite">
      <Icon
        className={`mx-auto h-12 w-12 ${good ? 'text-green-600' : waiting ? 'text-amber-500' : 'text-destructive'}`}
      />
      <p className="text-xl font-semibold">{good ? 'Thank you — you are paid.' : label}</p>
      <p className="text-muted-foreground">
        {good
          ? 'A receipt is on its way to your email.'
          : waiting
            ? 'Bank transfers take 3–5 business days. We will email you when it arrives.'
            : status === 'canceled' || status === 'failed'
              ? 'Nothing was charged. You can try again from your balance.'
              : null}
      </p>
    </div>
  )
}
