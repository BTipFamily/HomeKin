'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { formatAgendaDay } from '@/lib/agenda'
import { KIND_LABEL, MAX_NAME_LENGTH, type AgendaSuggestion } from '@/lib/agenda-ai'
import { priceLabel } from '@/lib/event-ideas'
import { addSuggestions, draftAgenda } from '@/lib/actions/agenda-draft'
import type { ActionState } from '@/lib/action-state'

type Row = AgendaSuggestion & { priceLevel: number | null; key: number; ticked: boolean }

const LENGTHS = [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480]

function lengthLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`
}

const SELECT_CLASS =
  'h-9 rounded-xl border border-input bg-card px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50'

/**
 * Asks for an AI draft and lets the committee choose from it. The suggestions
 * live only in this card until they are added; leaving the page drops them.
 */
export function AgendaAiCard({
  reunionId,
  days,
}: {
  reunionId: string
  /** Every day of the reunion; empty when its dates are not set yet. */
  days: string[]
}) {
  const router = useRouter()
  const [drafting, startDraft] = useTransition()
  const [adding, startAdd] = useTransition()
  const [rows, setRows] = useState<Row[]>([])
  const [unplaced, setUnplaced] = useState<string[]>([])
  const [result, setResult] = useState<ActionState | null>(null)
  const busy = drafting || adding
  const ticked = rows.filter((r) => r.ticked)

  function draft() {
    if (rows.length > 0 && !window.confirm('Replace these suggestions with a new draft?')) return
    setResult(null)
    startDraft(async () => {
      try {
        const reply = await draftAgenda(reunionId)
        if (reply.status === 'error') {
          setResult(reply)
          return
        }
        setRows(reply.suggestions.map((s, key) => ({ ...s, key, ticked: true })))
        setUnplaced(reply.unplaced)
      } catch {
        setResult({ status: 'error', message: 'The draft could not be made. Try again.' })
      }
    })
  }

  function change(key: number, patch: Partial<Row>) {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }

  function add() {
    setResult(null)
    startAdd(async () => {
      try {
        const state = await addSuggestions(
          reunionId,
          ticked.map(({ ideaId, name, date, time, durationMinutes }) => ({
            ideaId,
            name,
            date,
            time,
            durationMinutes,
          }))
        )
        setResult(state)
        if (state.status !== 'error') {
          setRows([])
          setUnplaced([])
          router.refresh()
        }
      } catch {
        // The request may have got through, so show what is there now.
        setResult({
          status: 'error',
          message: 'The connection was lost. Check the agenda below before adding again.',
        })
        router.refresh()
      }
    })
  }

  return (
    <section className="mb-6 rounded-lg border p-4 print:hidden" aria-labelledby="ai-draft-title">
      <h2 id="ai-draft-title" className="flex items-center gap-1.5 font-medium">
        <Sparkles className="h-4 w-4" />
        Draft with AI
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Claude suggests a day and time for each finalized activity, plus family time such as picnics,
        cookouts, talent shows and games. You choose what to add.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        Sent to Anthropic: activity and event names, their dates and times, the reunion&rsquo;s dates
        and location, and how many people are in each age group. No one&rsquo;s name or contact
        details.
      </p>

      {days.length === 0 ? (
        <p className="mt-3 text-sm">
          <Link href={`/reunion/${reunionId}/planning`} className="font-medium underline">
            Set the reunion&rsquo;s dates
          </Link>{' '}
          first.
        </p>
      ) : (
        <Button
          size="sm"
          variant={rows.length > 0 ? 'outline' : 'default'}
          className="mt-3"
          onClick={draft}
          disabled={busy}
        >
          <Sparkles className="mr-1.5 h-4 w-4" />
          {drafting ? 'Drafting…' : rows.length > 0 ? 'Draft again' : 'Draft the agenda'}
        </Button>
      )}
      {drafting && (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          This usually takes under half a minute. Stay on this page.
        </p>
      )}

      {rows.length > 0 && (
        <div className="mt-4 space-y-5">
          {unplaced.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Not placed: {unplaced.join(', ')}. Add {unplaced.length === 1 ? 'it' : 'them'} yourself
              from Ideas.
            </p>
          )}
          {days
            .filter((day) => rows.some((r) => r.date === day))
            .map((day) => (
              <div key={day}>
                <h3 className="mb-2 border-b pb-1 text-sm font-semibold">{formatAgendaDay(day)}</h3>
                <ul className="space-y-2">
                  {rows
                    .filter((r) => r.date === day)
                    .map((row) => (
                      <li
                        key={row.key}
                        className={`flex gap-3 rounded-lg border p-3 ${row.ticked ? '' : 'opacity-60'}`}
                      >
                        <input
                          type="checkbox"
                          checked={row.ticked}
                          disabled={busy}
                          onChange={(e) => change(row.key, { ticked: e.target.checked })}
                          aria-label={`Add ${row.name}`}
                          className="mt-1 h-4 w-4 shrink-0 accent-primary"
                        />
                        <div className="min-w-0 flex-1 space-y-2">
                          {row.ideaId ? (
                            <div className="flex flex-wrap items-center gap-1.5 font-medium">
                              {row.name}
                              <Badge variant="secondary" className="text-[11px]">
                                Finalized activity
                              </Badge>
                              {row.priceLevel !== null && row.priceLevel > 0 && (
                                <Badge variant="outline" className="text-[11px]">
                                  {priceLabel(row.priceLevel)} — set the price after adding
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <Input
                                value={row.name}
                                maxLength={MAX_NAME_LENGTH}
                                disabled={busy}
                                onChange={(e) => change(row.key, { name: e.target.value })}
                                aria-label="Name"
                                className="h-9"
                              />
                              <Badge variant="outline" className="shrink-0 text-[11px]">
                                {KIND_LABEL[row.kind]}
                              </Badge>
                            </div>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <select
                              value={row.date}
                              disabled={busy}
                              onChange={(e) => change(row.key, { date: e.target.value })}
                              aria-label={`Day for ${row.name}`}
                              className={SELECT_CLASS}
                            >
                              {days.map((d) => (
                                <option key={d} value={d}>
                                  {formatAgendaDay(d)}
                                </option>
                              ))}
                            </select>
                            <input
                              type="time"
                              value={row.time}
                              disabled={busy}
                              onChange={(e) => change(row.key, { time: e.target.value })}
                              aria-label={`Start time for ${row.name}`}
                              className={SELECT_CLASS}
                            />
                            <select
                              value={row.durationMinutes}
                              disabled={busy}
                              onChange={(e) =>
                                change(row.key, { durationMinutes: Number(e.target.value) })
                              }
                              aria-label={`Length of ${row.name}`}
                              className={SELECT_CLASS}
                            >
                              {[...new Set([...LENGTHS, row.durationMinutes])]
                                .sort((a, b) => a - b)
                                .map((m) => (
                                  <option key={m} value={m}>
                                    {lengthLabel(m)}
                                  </option>
                                ))}
                            </select>
                          </div>
                          {row.why && <p className="text-xs text-muted-foreground">{row.why}</p>}
                        </div>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          <Button size="sm" onClick={add} disabled={busy || ticked.length === 0}>
            {adding
              ? 'Adding…'
              : `Add ${ticked.length} ticked ${ticked.length === 1 ? 'suggestion' : 'suggestions'} to the draft`}
          </Button>
        </div>
      )}

      {result && (
        <p
          role={result.status === 'error' ? 'alert' : 'status'}
          className={`mt-3 text-sm ${
            result.status === 'error'
              ? 'text-destructive'
              : result.status === 'warning'
                ? 'text-amber-700 dark:text-amber-400'
                : 'text-muted-foreground'
          }`}
        >
          {result.message}
        </p>
      )}
    </section>
  )
}
