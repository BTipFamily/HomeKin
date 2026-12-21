import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ArrowLeft, Clock, MapPin, Users, ExternalLink, Lightbulb, Plus } from 'lucide-react'
import { formatCurrency } from '@/lib/utils'
import {
  buildAgenda,
  formatAgendaDay,
  formatAgendaTime,
  type AgendaAttendee,
  type AgendaEvent,
} from '@/lib/agenda'
import type { BookingMode } from '@/lib/event-pricing'
import { reunionDays } from '@/lib/event-days'
import { AgendaDraftCard } from './agenda-draft-card'
import { AgendaAiCard } from './agenda-ai-card'

// Covers the server actions on this page too: an AI draft can take a minute or
// two (src/lib/agenda-ai-request.ts gives up before this does).
export const maxDuration = 120

interface AgendaPageProps {
  params: Promise<{ id: string }>
}

const MODE_LABEL: Record<BookingMode, string | null> = {
  // The ordinary case needs no badge — a label on everything is noise.
  homekin: null,
  direct: 'Book with vendor',
  group: 'Group rate',
}

export default async function AgendaPage({ params }: AgendaPageProps) {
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
    .select('id, name, start_date, end_date, agenda_published_at')
    .eq('id', id)
    .single()
  if (!reunion) notFound()

  const isCommittee = isCommitteeRole(member.role)
  const published = Boolean(reunion.agenda_published_at)

  // For the committee's review: finalized activities that have no date yet.
  const { count: waitingCount } = isCommittee
    ? await supabase
        .from('reunion_ideas')
        .select('id', { count: 'exact', head: true })
        .eq('reunion_id', id)
        .not('finalized_at', 'is', null)
        .is('promoted_sub_event_id', null)
    : { count: 0 }

  const { data: events } = await supabase
    .from('sub_events')
    .select(
      'id, name, description, date, extra_dates, time, duration_minutes, location_name, cost_per_person, capacity, booking_mode, vendor_name'
    )
    .eq('reunion_id', id)
    .order('date')
    .order('time')

  // Headcounts come from the security-definer function: the signups select
  // policy shows a member only their own rows, so counting what they can read
  // would render every event as empty.
  const [{ data: headcountRows }, { data: signupRows }] = await Promise.all([
    supabase.rpc('event_headcounts', { p_reunion: id }),
    supabase
      .from('signups')
      .select('sub_event_id, member_id, headcount, status, member:member_id(id, name)')
      .in('sub_event_id', (events ?? []).map((e) => e.id)),
  ])

  const headcounts = Object.fromEntries(
    ((headcountRows ?? []) as { sub_event_id: string; headcount: number }[]).map((row) => [
      row.sub_event_id,
      Number(row.headcount),
    ])
  )

  const attendees: AgendaAttendee[] = (
    (signupRows ?? []) as unknown as {
      sub_event_id: string
      member_id: string
      headcount: number
      status: 'pending' | 'confirmed'
      member?: { id: string; name: string } | null
    }[]
  ).map((row) => ({
    sub_event_id: row.sub_event_id,
    member_id: row.member_id,
    member_name: row.member?.name ?? 'Someone',
    headcount: Number(row.headcount),
    status: row.status,
  }))

  const planned = buildAgenda(
    (events ?? []) as unknown as AgendaEvent[],
    attendees,
    headcounts,
    member.id
  )
  // While it is a draft the committee sees every day of the reunion, empty
  // ones too, so a gap shows up in review. After that, only days with events.
  const days = isCommittee && !published
    ? [
        ...planned,
        ...reunionDays(reunion.start_date, reunion.end_date)
          .filter((date) => !planned.some((d) => d.date === date))
          .map((date) => ({ date, entries: [], people: 0 })),
      ].sort((a, b) => a.date.localeCompare(b.date))
    : planned
  const eventCount = events?.length ?? 0

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <div className="print:hidden">
        <Button variant="ghost" size="sm" asChild className="-ml-2 mb-1">
          <Link href={`/reunion/${id}`}>
            <ArrowLeft className="mr-1.5 h-4 w-4" />
            {reunion.name}
          </Link>
        </Button>
      </div>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Agenda</h1>
          <p className="text-sm text-muted-foreground">
            {reunion.name} — everything that is happening, in order.
          </p>
        </div>
        <div className="flex shrink-0 gap-2 print:hidden">
          <Button variant="outline" size="sm" asChild>
            <Link href={`/reunion/${id}/ideas`}>
              <Lightbulb className="mr-1.5 h-4 w-4" />
              Ideas
            </Link>
          </Button>
          {isCommittee && (
            <Button variant="outline" size="sm" asChild>
              <Link href={`/reunion/${id}/events/new`}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add event
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Rendered once shared too, so the result of sharing stays on screen. */}
      {isCommittee && (
        <AgendaDraftCard
          reunionId={id}
          published={published}
          eventCount={eventCount}
          waitingCount={waitingCount ?? 0}
        />
      )}
      {isCommittee && !published && (
        <AgendaAiCard reunionId={id} days={reunionDays(reunion.start_date, reunion.end_date)} />
      )}

      {days.length === 0 ? (
        <div className="rounded-lg border border-dashed p-12 text-center text-muted-foreground">
          <p>
            {published || isCommittee
              ? 'No events yet. Once the committee adds some, they show up here by day.'
              : 'The committee is still putting the agenda together. You will get an email when it is ready.'}
          </p>
        </div>
      ) : (
        <div className="space-y-8">
          {days.map((day) => (
            <section key={day.date}>
              <div className="mb-3 flex items-baseline justify-between gap-3 border-b pb-1.5">
                <h2 className="text-lg font-semibold">{formatAgendaDay(day.date)}</h2>
                {day.people > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {day.people} {day.people === 1 ? 'person' : 'people'} across the day
                  </span>
                )}
              </div>

              {day.entries.length === 0 && (
                <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
                  Nothing planned yet.
                </p>
              )}
              <div className="space-y-3">
                {day.entries.map(({ event, attendees: going, people, goingMyself, dayNumber, dayCount }) => {
                  const badge = MODE_LABEL[event.booking_mode]
                  const time = formatAgendaTime(event.time)
                  return (
                    <div
                      key={event.id}
                      className={`rounded-lg border p-3 ${goingMyself ? 'border-primary/40 bg-primary/5' : ''}`}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <Link
                          href={`/reunion/${id}/events/${event.id}`}
                          className="font-medium hover:underline"
                        >
                          {event.name}
                        </Link>
                        <div className="flex items-center gap-1.5">
                          {dayCount > 1 && (
                            <Badge variant="outline" className="text-[11px]">
                              Day {dayNumber} of {dayCount}
                            </Badge>
                          )}
                          {goingMyself && (
                            <Badge variant="secondary" className="text-[11px]">
                              You&rsquo;re going
                            </Badge>
                          )}
                          {badge && (
                            <Badge variant="outline" className="text-[11px]">
                              {badge}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {time ?? 'Time to be confirmed'}
                        </span>
                        {event.location_name && (
                          <span className="flex items-center gap-1">
                            <MapPin className="h-3 w-3" />
                            {event.location_name}
                          </span>
                        )}
                        <span className="flex items-center gap-1">
                          <Users className="h-3 w-3" />
                          {people} going
                          {event.capacity ? ` of ${event.capacity}` : ''}
                        </span>
                        {event.cost_per_person > 0 && (
                          <span>
                            {formatCurrency(event.cost_per_person)} each
                            {event.booking_mode === 'group' && ' before group rate'}
                          </span>
                        )}
                        {event.vendor_name && (
                          <span className="flex items-center gap-1">
                            <ExternalLink className="h-3 w-3" />
                            {event.vendor_name}
                          </span>
                        )}
                      </div>

                      {/* Names only for the committee. An ordinary member can
                          read just their own signup, so listing what they can
                          see would show a roster of one and read as though
                          nobody else was coming. */}
                      {isCommittee && going.length > 0 && (
                        <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                          {going
                            .map((a) => `${a.member_name}${a.headcount > 1 ? ` (${a.headcount})` : ''}`)
                            .join(', ')}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
