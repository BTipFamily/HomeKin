'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Lock, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { shareAgenda } from '@/lib/actions/agenda'
import type { ActionState } from '@/lib/action-state'

/**
 * The committee's notice that the agenda is still a draft, with the button
 * that shares it. Once shared only the outcome is left, until the page is next
 * opened: how many people were emailed, or that some could not be.
 */
export function AgendaDraftCard({
  reunionId,
  published,
  eventCount,
  waitingCount,
}: {
  reunionId: string
  published: boolean
  eventCount: number
  /** Finalized activities that have no date yet. */
  waitingCount: number
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<ActionState | null>(null)

  function share() {
    if (
      !window.confirm(
        'Share the agenda with the whole family? Everyone gets an email, and they can start signing up. This cannot be undone.'
      )
    ) {
      return
    }
    startTransition(async () => {
      const state = await shareAgenda(reunionId)
      setResult(state)
      router.refresh()
    })
  }

  const outcome = result && result.status !== 'idle' && (
    <p
      role={result.status === 'error' ? 'alert' : 'status'}
      className={`text-sm ${
        result.status === 'error'
          ? 'text-destructive'
          : result.status === 'warning'
            ? 'text-amber-700 dark:text-amber-400'
            : 'text-muted-foreground'
      }`}
    >
      {result.message}
    </p>
  )

  if (published) {
    return outcome ? <div className="mb-6 rounded-lg border p-4 print:hidden">{outcome}</div> : null
  }

  return (
    <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30 print:hidden">
      <p className="flex items-center gap-1.5 font-medium">
        <Lock className="h-4 w-4" />
        Draft: only the committee can see this agenda
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        Review it day by day. When it looks right, share it: the family gets an email and a notice on
        the reunion page, and can start signing up.
      </p>
      {waitingCount > 0 && (
        <p className="mt-2 text-sm">
          <Link href={`/reunion/${reunionId}/ideas`} className="font-medium underline">
            {waitingCount} finalized{' '}
            {waitingCount === 1 ? 'activity still needs' : 'activities still need'} a date
          </Link>
        </p>
      )}
      <div className="mt-3 space-y-2">
        {eventCount > 0 ? (
          <Button size="sm" onClick={share} disabled={pending}>
            <Send className="mr-1.5 h-4 w-4" />
            {pending ? 'Sharing…' : 'Share with the family'}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Add an event to share the agenda.</p>
        )}
        {outcome}
      </div>
    </div>
  )
}
