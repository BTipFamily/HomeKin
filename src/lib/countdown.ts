// The "next up" on the dashboard: which reunion to put first, and how far off.

type Dated = { start_date: string | null; end_date: string | null; year: number }

/**
 * Today's date as YYYY-MM-DD in UTC, the form reunion dates are stored in and
 * the convention the rest of the app keeps (see `today()` in lib/statements).
 * UTC runs ahead of US time in the evening, which `reunionTiming` allows for.
 */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Whole days from `today` to `date` (both YYYY-MM-DD); negative if past. */
export function daysUntil(date: string, today: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)
  return Math.round(ms / 86_400_000)
}

export type ReunionTiming =
  | { kind: 'upcoming'; days: number }
  | { kind: 'happening' }
  | { kind: 'past' }
  | { kind: 'undated' }

/**
 * Where a reunion stands relative to today.
 *
 * A reunion stays "happening" for one UTC day past its last day: on the final
 * evening in the US it is already the next day in UTC, and telling a family
 * their reunion is over while they are still at the cookout is the wrong way
 * round.
 */
export function reunionTiming(r: Dated, today: string): ReunionTiming {
  if (!r.start_date) return { kind: 'undated' }
  const toStart = daysUntil(r.start_date, today)
  if (toStart > 0) return { kind: 'upcoming', days: toStart }
  const end = r.end_date ?? r.start_date
  return daysUntil(end, today) >= -1 ? { kind: 'happening' } : { kind: 'past' }
}

/**
 * The reunion to feature: one happening now, else the soonest upcoming, else
 * the newest undated one (still being planned), else the most recent past one.
 */
export function pickFeatured<T extends Dated>(reunions: T[], today: string): T | null {
  const timed = reunions.map((r) => ({ r, t: reunionTiming(r, today) }))
  const happening = timed.find((x) => x.t.kind === 'happening')
  if (happening) return happening.r
  const upcoming = timed
    .filter((x): x is { r: T; t: { kind: 'upcoming'; days: number } } => x.t.kind === 'upcoming')
    .sort((a, b) => a.t.days - b.t.days)[0]
  if (upcoming) return upcoming.r
  const undated = timed.filter((x) => x.t.kind === 'undated').sort((a, b) => b.r.year - a.r.year)[0]
  if (undated) return undated.r
  const past = timed
    .filter((x) => x.t.kind === 'past')
    .sort((a, b) => (b.r.start_date ?? '').localeCompare(a.r.start_date ?? ''))[0]
  return past?.r ?? null
}
