'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { CalendarCheck, Loader2, MapPin, Plus, X } from 'lucide-react'
import { formatCurrency } from '@/lib/utils'
import { formatAgendaDay } from '@/lib/agenda'
import {
  decideDateAndPlace,
  removeShortlistedLocation,
  shortlistLocation,
} from '@/lib/actions/planning'

type ShortlistRow = {
  id: string
  name: string
  city: string | null
  capacity: number | null
  est_cost_per_person: number | null
  accessibility_notes: string | null
}

/**
 * The two decisions everything downstream waits on.
 *
 * Deliberately one component: choosing a date and choosing a place are the
 * same act, and splitting them across two screens is how a committee ends up
 * with a venue that is free on a weekend nobody can travel.
 */
export function PlanningDecisions({
  reunionId,
  shortlist,
  votes,
  currentStartDate,
  currentEndDate,
  currentLocation,
}: {
  reunionId: string
  shortlist: ShortlistRow[]
  votes: Record<string, number>
  currentStartDate: string | null
  currentEndDate: string | null
  currentLocation: string | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const [startDate, setStartDate] = useState(currentStartDate ?? '')
  const [endDate, setEndDate] = useState(currentEndDate ?? '')
  const [locationId, setLocationId] = useState<string | null>(null)
  const [newPlace, setNewPlace] = useState('')

  function run(action: () => Promise<unknown>) {
    setError(null)
    startTransition(async () => {
      try {
        await action()
        router.refresh()
      } catch (e) {
        setError(e instanceof Error ? e.message : 'That did not work.')
      }
    })
  }

  return (
    <div className="space-y-6">
      {/* Places being considered */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Places to consider</CardTitle>
          <CardDescription>
            List the places you are weighing up, then pick the one to settle on.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-end gap-2">
            <div className="flex-1 space-y-1">
              <Label htmlFor="new-place" className="text-xs">
                Add a place
              </Label>
              <Input
                id="new-place"
                value={newPlace}
                onChange={(e) => setNewPlace(e.target.value)}
                placeholder="Riverside Lodge, Asheville NC"
              />
            </div>
            <Button
              variant="outline"
              disabled={isPending || !newPlace.trim()}
              onClick={() =>
                run(async () => {
                  await shortlistLocation(reunionId, { name: newPlace.trim() })
                  setNewPlace('')
                })
              }
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              Add
            </Button>
          </div>

          {shortlist.length > 0 && (
            <div className="space-y-2 border-t pt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Shortlist
              </p>
              {shortlist.map((place) => (
                <button
                  key={place.id}
                  type="button"
                  onClick={() => setLocationId(place.id === locationId ? null : place.id)}
                  className={`flex w-full items-center justify-between gap-3 rounded-md border p-3 text-left transition-colors ${
                    locationId === place.id ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{place.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {[
                        place.city,
                        place.capacity ? `holds ${place.capacity}` : null,
                        place.est_cost_per_person
                          ? `${formatCurrency(place.est_cost_per_person)} each`
                          : null,
                        place.accessibility_notes,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'No details yet'}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge variant="outline" className="tabular-nums">
                      {votes[place.id] ?? 0} {votes[place.id] === 1 ? 'vote' : 'votes'}
                    </Badge>
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`Remove ${place.name}`}
                      className="text-muted-foreground hover:text-destructive"
                      onClick={(e) => {
                        e.stopPropagation()
                        run(() => removeShortlistedLocation(place.id, reunionId))
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.stopPropagation()
                          run(() => removeShortlistedLocation(place.id, reunionId))
                        }
                      }}
                    >
                      <X className="h-4 w-4" />
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Decide */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Settle the date and place</CardTitle>
          <CardDescription>
            Everything after this waits on it — the budget estimator, the timeline and event
            pricing all need a date and a place to mean anything.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {currentStartDate && (
            <p className="text-sm text-muted-foreground">
              Currently {formatAgendaDay(currentStartDate)}
              {currentEndDate && ` – ${formatAgendaDay(currentEndDate)}`}
              {currentLocation && ` at ${currentLocation}`}.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="decide-start" className="text-xs">Start</Label>
              <Input
                id="decide-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="decide-end" className="text-xs">End</Label>
              <Input
                id="decide-end"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>

          {shortlist.length > 0 && (
            <p className="text-xs text-muted-foreground">
              <MapPin className="mr-1 inline h-3 w-3" />
              {locationId
                ? `Using ${shortlist.find((s) => s.id === locationId)?.name}.`
                : 'Pick a shortlisted place above, or leave the location as it is.'}
            </p>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          <Button
            disabled={isPending || !startDate}
            onClick={() =>
              run(() =>
                decideDateAndPlace(reunionId, {
                  startDate,
                  endDate: endDate || null,
                  locationId,
                })
              )
            }
          >
            {isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <CalendarCheck className="mr-2 h-4 w-4" />
            )}
            Settle it
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
