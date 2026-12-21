// The running order for the weekend.
//
// Distinct from the planning timeline, which is the committee's to-do list in
// the months beforehand. This is what happens on the day, in order, with who is
// going — the thing that gets printed and left on a table by the door.
//
// Pure, so the grouping and ordering are testable without a database.

import type { BookingMode } from '@/lib/event-pricing'
import { eventDates } from '@/lib/event-days'

export type AgendaEvent = {
  id: string
  name: string
  description: string | null
  /** 'YYYY-MM-DD'. */
  date: string
  /** 'HH:MM' or 'HH:MM:SS', or null for "sometime that day". */
  time: string | null
  duration_minutes: number | null
  /** Further days the event runs on, same time (047). */
  extra_dates?: string[] | null
  location_name: string | null
  cost_per_person: number
  capacity: number | null
  booking_mode: BookingMode
  vendor_name: string | null
}

export type AgendaAttendee = {
  sub_event_id: string
  member_id: string
  member_name: string
  headcount: number
  status: 'pending' | 'confirmed'
}

export type AgendaEntry = {
  event: AgendaEvent
  /**
   * Who is going. Empty for an ordinary member, who cannot read other people's
   * signups — see `people` for what they get instead.
   */
  attendees: AgendaAttendee[]
  /** Total people, which every viewer can see. */
  people: number
  /** Whether the viewer is among them. */
  goingMyself: boolean
  /** 1-based, for an event on several days: "Day 2 of 3". */
  dayNumber: number
  dayCount: number
}

export type AgendaDay = {
  /** 'YYYY-MM-DD'. */
  date: string
  entries: AgendaEntry[]
  /** People across the day, counting somebody at two events twice. */
  people: number
}

/**
 * Minutes past midnight, for ordering. Untimed events sort last: "sometime on
 * Saturday" belongs after everything with a slot, not at 00:00 ahead of
 * breakfast.
 */
function minutesOf(time: string | null): number {
  if (!time) return Number.MAX_SAFE_INTEGER
  const [hours, minutes] = time.split(':').map(Number)
  if (!Number.isFinite(hours)) return Number.MAX_SAFE_INTEGER
  return hours * 60 + (Number.isFinite(minutes) ? minutes : 0)
}

/**
 * Groups events into days, each in running order.
 *
 * `headcounts` comes from the event_headcounts SQL function rather than from
 * the signup rows, because an ordinary member can only read their own signups
 * and would otherwise see every event as empty.
 */
export function buildAgenda(
  events: AgendaEvent[],
  attendees: AgendaAttendee[],
  headcounts: Record<string, number>,
  currentMemberId: string
): AgendaDay[] {
  const byEvent = new Map<string, AgendaAttendee[]>()
  for (const attendee of attendees) {
    const list = byEvent.get(attendee.sub_event_id) ?? []
    list.push(attendee)
    byEvent.set(attendee.sub_event_id, list)
  }

  const byDate = new Map<string, AgendaEntry[]>()

  for (const event of events) {
    const eventAttendees = (byEvent.get(event.id) ?? []).sort((a, b) =>
      a.member_name.localeCompare(b.member_name)
    )

    // An event on several days appears on each, with the same signups: one
    // signup covers every day.
    const dates = eventDates(event)
    dates.forEach((date, i) => {
      const entry: AgendaEntry = {
        event,
        attendees: eventAttendees,
        people: headcounts[event.id] ?? 0,
        goingMyself: eventAttendees.some((a) => a.member_id === currentMemberId),
        dayNumber: i + 1,
        dayCount: dates.length,
      }
      const list = byDate.get(date) ?? []
      list.push(entry)
      byDate.set(date, list)
    })
  }

  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entries]) => ({
      date,
      entries: entries.sort(
        (a, b) =>
          minutesOf(a.event.time) - minutesOf(b.event.time) ||
          a.event.name.localeCompare(b.event.name)
      ),
      people: entries.reduce((sum, entry) => sum + entry.people, 0),
    }))
}

/** "Sat 1 Aug" — a heading, not a sentence. */
export function formatAgendaDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  // Built in UTC so a date-only string does not slip a day west of Greenwich,
  // the same reason payment-schedule.ts avoids new Date(string).
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

/** "also Sat, Aug 7 and Sun, Aug 8", or null for an event on one day. */
export function alsoOnLabel(event: { date: string; extra_dates?: string[] | null }): string | null {
  const others = eventDates(event).slice(1).map(formatAgendaDay)
  if (others.length === 0) return null
  const last = others[others.length - 1]
  return others.length === 1 ? `also ${last}` : `also ${others.slice(0, -1).join('; ')} and ${last}`
}

/** '2:30 PM', or null when the event has no set time. */
export function formatAgendaTime(time: string | null): string | null {
  if (!time) return null
  const [hours, minutes] = time.split(':').map(Number)
  if (!Number.isFinite(hours)) return null
  const suffix = hours >= 12 ? 'PM' : 'AM'
  const display = hours % 12 === 0 ? 12 : hours % 12
  return `${display}:${String(Number.isFinite(minutes) ? minutes : 0).padStart(2, '0')} ${suffix}`
}

/**
 * The notice posted, and emailed, when the committee shares the agenda. Kept
 * here so the wording is tested: it is the first the family hears of it.
 */
export function agendaInvite({
  reunionName,
  eventCount,
  dayCount,
}: {
  reunionName: string
  eventCount: number
  dayCount: number
}): { title: string; body: string } {
  const things = eventCount === 1 ? '1 activity' : `${eventCount} activities`
  const over = dayCount > 1 ? ` over ${dayCount} days` : ''
  return {
    title: `The agenda for ${reunionName} is ready`,
    body:
      `The committee has planned ${things}${over}. ` +
      `Have a look and sign up for the ones your household will come to.`,
  }
}
