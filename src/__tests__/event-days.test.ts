// Which days an activity runs on: the reunion's days offered on the form, and
// what comes back from it. A day read wrong puts an activity on the agenda on
// a day nobody planned.

import { eventDates, extraDatesProblem, readExtraDates, reunionDays } from '@/lib/event-days'

function form(...days: string[]): FormData {
  const fd = new FormData()
  for (const d of days) fd.append('extra_dates', d)
  return fd
}

describe('reunionDays', () => {
  it('lists every day, first to last, across a month end', () => {
    expect(reunionDays('2027-07-30', '2027-08-02')).toEqual([
      '2027-07-30',
      '2027-07-31',
      '2027-08-01',
      '2027-08-02',
    ])
  })

  it('is one day when the reunion is one day', () => {
    expect(reunionDays('2027-08-01', '2027-08-01')).toEqual(['2027-08-01'])
  })

  it('is empty when a date is missing or the dates are backwards', () => {
    expect(reunionDays(null, '2027-08-01')).toEqual([])
    expect(reunionDays('2027-08-03', '2027-08-01')).toEqual([])
    expect(reunionDays('2027-02-30', '2027-03-01')).toEqual([])
  })
})

describe('readExtraDates', () => {
  it('drops the first day, repeats and anything that is not a date, in order', () => {
    expect(
      readExtraDates(form('2027-08-03', '2027-08-01', '2027-08-02', '2027-08-03', 'soon'), '2027-08-01')
    ).toEqual(['2027-08-02', '2027-08-03'])
  })

  it('is empty when nothing is ticked', () => {
    expect(readExtraDates(new FormData(), '2027-08-01')).toEqual([])
  })
})

describe('extraDatesProblem', () => {
  it('refuses a day before the first, and nothing else', () => {
    expect(extraDatesProblem('2027-08-02', ['2027-08-01', '2027-08-03'])).toMatch(/before the first day/)
    expect(extraDatesProblem('2027-08-02', ['2027-08-03'])).toBeNull()
    expect(extraDatesProblem('2027-08-02', [])).toBeNull()
  })
})

describe('eventDates', () => {
  it('is the first day then the rest, sorted', () => {
    expect(eventDates({ date: '2027-08-02', extra_dates: ['2027-08-04', '2027-08-03'] })).toEqual([
      '2027-08-02',
      '2027-08-03',
      '2027-08-04',
    ])
    expect(eventDates({ date: '2027-08-02' })).toEqual(['2027-08-02'])
  })
})
