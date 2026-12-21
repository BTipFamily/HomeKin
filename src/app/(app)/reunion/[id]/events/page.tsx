import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Plus, Calendar, MapPin, Clock, Users, DollarSign, ArrowRight } from 'lucide-react'
import { formatDate, formatTime, formatCurrency } from '@/lib/utils'
import { alsoOnLabel } from '@/lib/agenda'

interface EventsPageProps {
  params: Promise<{ id: string }>
}

export default async function EventsPage({ params }: EventsPageProps) {
  const { id } = await params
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

  const { data: events } = await supabase
    .from('sub_events')
    .select('*')
    .eq('reunion_id', id)
    .order('date')
    .order('time')

  // Get user's signups
  const { data: userSignups } = await supabase
    .from('signups')
    .select('sub_event_id, headcount, status')
    .eq('member_id', member.id)

  const signupMap = new Map(userSignups?.map((s) => [s.sub_event_id, s]) ?? [])

  // Via the security-definer function rather than a direct query: the signups
  // select policy shows a member only their own rows, so counting those made
  // every event look nearly empty and "Full" never appeared for anyone but the
  // committee.
  const { data: signupCounts } = await supabase.rpc('event_headcounts', { p_reunion: id })

  // One already-aggregated row per event, so this sets rather than accumulates.
  const countMap = new Map<string, number>(
    ((signupCounts ?? []) as { sub_event_id: string; headcount: number }[]).map((row) => [
      row.sub_event_id,
      Number(row.headcount),
    ])
  )

  const canManage = isCommitteeRole(member.role)

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <Link
            href={`/reunion/${id}`}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            ← {reunion.name}
          </Link>
          <h1 className="text-3xl font-bold tracking-tight">Events</h1>
        </div>
        {canManage && (
          <Button asChild size="sm">
            <Link href={`/reunion/${id}/events/new`}>
              <Plus className="mr-1.5 h-4 w-4" />
              Add Event
            </Link>
          </Button>
        )}
      </div>

      {(!events || events.length === 0) ? (
        <div className="rounded-2xl border border-dashed border-border bg-card/50 p-12 text-center text-muted-foreground">
          <Calendar className="mx-auto mb-3 h-10 w-10 opacity-30" />
          <p>No events yet.</p>
          {canManage && (
            <Button asChild className="mt-4">
              <Link href={`/reunion/${id}/events/new`}>Add the first event</Link>
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {events.map((event) => {
            const mySignup = signupMap.get(event.id)
            const signedUpCount = countMap.get(event.id) ?? 0
            const isFull = event.capacity !== null && signedUpCount >= event.capacity

            return (
              <Card key={event.id} className="group overflow-hidden">
                <CardHeader className="flex-row items-start gap-4 space-y-0 pb-2">
                  <DateTile date={event.date} />
                  <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="text-lg">
                        <Link href={`/reunion/${id}/events/${event.id}`} className="hover:text-primary">
                          {event.name}
                        </Link>
                      </CardTitle>
                      {/* Two lines here; the whole of it is on the event's page. */}
                      {event.description && (
                        <CardDescription className="mt-1 line-clamp-2">{event.description}</CardDescription>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {mySignup && (
                        <Badge className="bg-success/10 text-success-foreground border-success-border">
                          Signed up ({mySignup.headcount})
                        </Badge>
                      )}
                      {isFull && !mySignup && (
                        <Badge variant="secondary">Full</Badge>
                      )}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="sm:pl-[5.5rem]">
                  <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
                    <span className="flex items-center gap-1.5 sm:hidden">
                      <Calendar className="h-3.5 w-3.5" />
                      {formatDate(event.date)}
                    </span>
                    {alsoOnLabel(event) && <span>{alsoOnLabel(event)}</span>}
                    {event.time && (
                      <span className="flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5" />
                        {formatTime(event.time)}
                      </span>
                    )}
                    {event.location_name && (
                      <span className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5" />
                        {event.location_name}
                      </span>
                    )}
                    {event.cost_per_person > 0 && (
                      <span className="flex items-center gap-1.5">
                        <DollarSign className="h-3.5 w-3.5" />
                        {formatCurrency(event.cost_per_person)} / person
                      </span>
                    )}
                    {event.capacity && (
                      <span className="flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5" />
                        {signedUpCount}/{event.capacity} spots
                      </span>
                    )}
                  </div>
                  {event.capacity ? (
                    <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-primary/10" aria-hidden>
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-primary to-gold"
                        style={{ width: `${Math.min(100, Math.round((signedUpCount / event.capacity) * 100))}%` }}
                      />
                    </div>
                  ) : null}
                  <Button asChild size="sm" variant={mySignup ? 'outline' : 'default'}>
                    <Link href={`/reunion/${id}/events/${event.id}`}>
                      {mySignup ? 'Manage signup' : 'View & sign up'}
                      <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}

/**
 * The day as a calendar leaf: month over a big date, so a list of events reads
 * like a calendar at a glance rather than a column of identical cards.
 */
function DateTile({ date }: { date: string | null }) {
  if (!date) return null
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return null
  const month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
  const day = d.getUTCDate()
  const weekday = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
  return (
    <div
      className="hidden w-14 shrink-0 overflow-hidden rounded-xl border border-border/70 bg-card text-center shadow-sm sm:block"
      aria-hidden
    >
      <p className="bg-primary py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary-foreground">
        {month}
      </p>
      <p className="pt-1 font-serif text-2xl font-bold leading-none tabular-nums">{day}</p>
      <p className="pb-1.5 pt-0.5 text-[10px] font-medium uppercase text-muted-foreground">{weekday}</p>
    </div>
  )
}
