import { daysUntil, pickFeatured, reunionTiming, todayIso } from '@/lib/countdown'

const r = (start: string | null, end: string | null = start, year = 2026) => ({
  start_date: start,
  end_date: end,
  year,
})

test('todayIso is the UTC date', () => {
  expect(todayIso(new Date('2026-12-13T23:30:00Z'))).toBe('2026-12-13')
})

test('daysUntil counts whole days either way', () => {
  expect(daysUntil('2026-12-20', '2026-12-13')).toBe(7)
  expect(daysUntil('2026-12-13', '2026-12-13')).toBe(0)
  expect(daysUntil('2026-12-01', '2026-12-13')).toBe(-12)
})

describe('reunionTiming', () => {
  test('upcoming, with days to go', () => {
    expect(reunionTiming(r('2027-07-30', '2027-08-02'), '2026-12-13')).toEqual({ kind: 'upcoming', days: 229 })
  })
  test('happening from the first day through the last', () => {
    expect(reunionTiming(r('2026-12-13', '2026-12-15'), '2026-12-13')).toEqual({ kind: 'happening' })
    expect(reunionTiming(r('2026-12-11', '2026-12-13'), '2026-12-13')).toEqual({ kind: 'happening' })
  })
  test('still happening the UTC day after the last, which is the last evening in the US', () => {
    expect(reunionTiming(r('2026-12-10', '2026-12-12'), '2026-12-13')).toEqual({ kind: 'happening' })
    expect(reunionTiming(r('2026-12-10', '2026-12-11'), '2026-12-13')).toEqual({ kind: 'past' })
  })
  test('past, and undated', () => {
    expect(reunionTiming(r('2026-07-30', '2026-08-02'), '2026-12-13')).toEqual({ kind: 'past' })
    expect(reunionTiming(r(null), '2026-12-13')).toEqual({ kind: 'undated' })
  })
})

describe('pickFeatured', () => {
  const today = '2026-12-13'
  test('a reunion happening now beats everything', () => {
    const now = r('2026-12-12', '2026-12-14')
    expect(pickFeatured([r('2027-01-01'), now, r(null, null, 2028)], today)).toBe(now)
  })
  test('else the soonest upcoming', () => {
    const soon = r('2027-03-01')
    expect(pickFeatured([r('2027-09-01'), soon, r('2026-01-01')], today)).toBe(soon)
  })
  test('else the newest undated, being planned', () => {
    const planning = r(null, null, 2027)
    expect(pickFeatured([r(null, null, 2025), planning, r('2026-07-30')], today)).toBe(planning)
  })
  test('else the most recent past one, or nothing', () => {
    const recent = r('2026-07-30', '2026-08-02')
    expect(pickFeatured([r('2024-07-01'), recent], today)).toBe(recent)
    expect(pickFeatured([], today)).toBeNull()
  })
})
