// Which days an activity runs on.
//
// An event's `date` is its first day: deadlines, reminders, statements and the
// ledger all read it. `extra_dates` (047) lists any further days, same time,
// covered by the same signup and price: the pool open all weekend, breakfast
// each morning. Pure, so the parsing is testable without a form.

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** At most this many further days, matching the check in 047. */
export const MAX_EXTRA_DAYS = 30

function isIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * Every day of the reunion, first to last. Empty when either date is missing
 * or they are the wrong way round, so the form falls back to a single date.
 */
export function reunionDays(startDate: string | null, endDate: string | null): string[] {
  if (!startDate || !endDate || !isIsoDay(startDate) || !isIsoDay(endDate)) return []
  if (endDate < startDate) return []
  const days: string[] = []
  for (let day = startDate; day <= endDate && days.length <= MAX_EXTRA_DAYS; day = addDays(day, 1)) {
    days.push(day)
  }
  return days
}

/**
 * The further days ticked on the form: valid, without the first day, without
 * repeats, in order. The form offers every reunion day, including whichever
 * the committee then picks as the first, so dropping it here is expected.
 */
export function readExtraDates(formData: FormData, firstDate: string | null): string[] {
  const picked = formData
    .getAll('extra_dates')
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => isIsoDay(v) && v !== firstDate)
  return [...new Set(picked)].sort().slice(0, MAX_EXTRA_DAYS)
}

/** What to tell the committee when a ticked day is before the first day. */
export function extraDatesProblem(firstDate: string | null, extraDates: string[]): string | null {
  return firstDate && extraDates.some((d) => d < firstDate)
    ? 'One of the ticked days is before the first day. Set the first day to the earliest one.'
    : null
}

/** All the days an event runs on, in order. */
export function eventDates(event: { date: string; extra_dates?: string[] | null }): string[] {
  return [...new Set([event.date, ...(event.extra_dates ?? [])])].sort()
}
