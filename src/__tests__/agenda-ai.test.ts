import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Anthropic from '@anthropic-ai/sdk'
import {
  agendaBrief,
  countAgeGroups,
  readChosen,
  readSuggestions,
  readTime,
  type RawSuggestion,
} from '@/lib/agenda-ai'
import {
  AgendaAiError,
  NOT_SET_UP,
  agendaAiMissingKey,
  requestAgendaDraft,
} from '@/lib/agenda-ai-request'

const days = ['2027-07-02', '2027-07-03', '2027-07-04']
const activities = [
  { id: 'idea-uuid-1', name: 'Lake hike' },
  { id: 'idea-uuid-2', name: 'Aquarium' },
]
const events = [
  { name: 'Fish fry', dates: ['2027-07-03'], time: '18:00:00', durationMinutes: 120 },
]
const people = countAgeGroups(['1990-01-01', null], days[0])
const brief = () => agendaBrief({ days, location: ' Lake Hartwell ', people, events, activities })

const item = (over: Partial<RawSuggestion> = {}): RawSuggestion => ({
  activity_ref: null,
  name: 'Talent show',
  kind: 'entertainment',
  date: '2027-07-03',
  start_time: '20:30',
  duration_minutes: 90,
  why: 'Everyone is there after dinner.',
  ...over,
})

describe('countAgeGroups', () => {
  it('uses the age on the first day of the reunion', () => {
    // Turns 13 on the second day, so still 12 when it starts.
    expect(countAgeGroups(['2014-07-03'], '2027-07-02').age_5_to_12).toBe(1)
    expect(countAgeGroups(['2014-07-02'], '2027-07-02').age_13_to_17).toBe(1)
  })

  it('puts each boundary in the right group and counts the unknown ones', () => {
    expect(
      countAgeGroups(
        ['2022-07-03', '2022-07-02', '2009-07-03', '2009-07-02', '1962-07-03', '1962-07-02', null],
        '2027-07-02'
      )
    ).toEqual({
      under_5: 1,
      age_5_to_12: 1,
      age_13_to_17: 1,
      age_18_to_64: 2,
      age_65_and_over: 1,
      age_unknown: 1,
    })
  })
})

describe('agendaBrief', () => {
  it('sends exactly the agreed fields', () => {
    expect(brief()).toEqual({
      days: [
        { date: '2027-07-02', weekday: 'Friday' },
        { date: '2027-07-03', weekday: 'Saturday' },
        { date: '2027-07-04', weekday: 'Sunday' },
      ],
      location: 'Lake Hartwell',
      people_by_age: people,
      already_on_agenda: [
        { name: 'Fish fry', dates: ['2027-07-03'], start_time: '18:00', duration_minutes: 120 },
      ],
      activities_to_place: [
        { ref: 'a1', name: 'Lake hike' },
        { ref: 'a2', name: 'Aquarium' },
      ],
    })
  })

  it('drops anything else a row carries, and our own ids', () => {
    const extra = { description: 'SECRET-NOTE', email: 'SECRET@x.com', memberName: 'SECRET-PERSON' }
    const sent = JSON.stringify(
      agendaBrief({
        days,
        location: null,
        people,
        events: events.map((e) => ({ ...e, ...extra })),
        activities: activities.map((a) => ({ ...a, ...extra })),
      })
    )
    expect(sent).not.toMatch(/SECRET/)
    expect(sent).not.toContain('idea-uuid')
  })
})

describe('readTime', () => {
  it('accepts real times only', () => {
    expect(readTime('09:05')).toBe('09:05')
    expect(readTime('09:05:00')).toBe('09:05')
    for (const bad of ['24:00', '9:05', '12:60', 'noon', '', null, 5]) expect(readTime(bad)).toBeNull()
  })
})

describe('readSuggestions', () => {
  const read = (items: RawSuggestion[]) => readSuggestions(items, { days, activities, events })

  it('maps refs back, keeps our name, and orders by day and time', () => {
    const { suggestions, unplaced } = read([
      item(),
      item({ activity_ref: 'a2', name: 'The aquarium trip', date: '2027-07-04', start_time: '10:00' }),
      item({ activity_ref: 'a1', name: 'Hike', start_time: '09:00' }),
    ])
    expect(suggestions.map((s) => [s.ideaId, s.name, s.time])).toEqual([
      ['idea-uuid-1', 'Lake hike', '09:00'],
      [null, 'Talent show', '20:30'],
      ['idea-uuid-2', 'Aquarium', '10:00'],
    ])
    expect(unplaced).toEqual([])
  })

  it('reports activities the reply left out, repeated or put on another day', () => {
    const { suggestions, unplaced } = read([
      item({ activity_ref: 'a1' }),
      item({ activity_ref: 'a1', date: '2027-07-04' }),
      item({ activity_ref: 'a2', date: '2027-07-09' }),
    ])
    expect(suggestions).toHaveLength(1)
    expect(unplaced).toEqual(['Aquarium'])
  })

  it('drops made-up refs, bad times, silly lengths and empty names', () => {
    expect(
      read([
        item({ activity_ref: 'a9' }),
        item({ start_time: '25:00' }),
        item({ duration_minutes: 0 }),
        item({ duration_minutes: 5000 }),
        item({ name: '   ' }),
        item({ name: 'x'.repeat(121) }),
      ]).suggestions
    ).toEqual([])
  })

  it('drops an idea that repeats the agenda, a finalized activity or itself', () => {
    const { suggestions } = read([
      item({ name: 'fish fry' }),
      item({ name: 'Lake Hike' }),
      item(),
      item({ start_time: '21:00' }),
    ])
    expect(suggestions.map((s) => s.name)).toEqual(['Talent show'])
  })
})

describe('readChosen', () => {
  const row = { ideaId: null, name: 'Picnic', date: days[0], time: '17:00', durationMinutes: 120 }

  it('returns only the known fields', () => {
    expect(readChosen([{ ...row, cost_per_person: 5, family_id: 'x' }], days)).toEqual([row])
  })

  it.each([
    [[], /at least one/],
    ['nope', /at least one/],
    [Array(41).fill(row), /too many/],
    [[null], /name/],
    [[{ ...row, time: '' }], /start time/],
    [[{ ...row, date: '2027-08-01' }], /day of the reunion/],
    [[{ ...row, durationMinutes: '120' }], /length/],
    [[{ ...row, ideaId: 'a' }, { ...row, ideaId: 'a' }], /listed twice/],
  ])('refuses %#', (input, message) => {
    expect(() => readChosen(input, days)).toThrow(message)
  })
})

describe('requestAgendaDraft', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const reply = (text: string, stop_reason = 'end_turn') => ({
    stop_reason,
    content: [{ type: 'text', text }],
  })
  const clientWith = (create: ReturnType<typeof vi.fn>) =>
    (() => ({ beta: { messages: { create } } })) as unknown as () => Anthropic
  const failure = async (create: ReturnType<typeof vi.fn>) => {
    const error = await requestAgendaDraft(brief(), clientWith(create)).catch((e) => e)
    expect(error).toBeInstanceOf(AgendaAiError)
    return (error as Error).message
  }

  it('sends the brief and nothing else about the family', async () => {
    const create = vi.fn().mockResolvedValue(reply(JSON.stringify({ items: [item()] })))
    expect(await requestAgendaDraft(brief(), clientWith(create))).toEqual([item()])
    const [params] = create.mock.calls[0]
    expect(JSON.parse(params.messages[0].content)).toEqual(brief())
    expect(params.model).toBe('claude-opus-5-5')
    expect(params.metadata).toBeUndefined()
  })

  it('reads the last text block, after a fallback', async () => {
    const create = vi.fn().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [
        { type: 'text', text: '{"items": [' },
        { type: 'fallback' },
        { type: 'text', text: JSON.stringify({ items: [item()] }) },
      ],
    })
    expect(await requestAgendaDraft(brief(), clientWith(create))).toHaveLength(1)
  })

  it('explains a refusal, a cut-off reply and one it cannot read', async () => {
    expect(await failure(vi.fn().mockResolvedValue(reply('', 'refusal')))).toMatch(/declined/)
    expect(await failure(vi.fn().mockResolvedValue(reply('{"items', 'max_tokens')))).toMatch(/unfinished/)
    expect(await failure(vi.fn().mockResolvedValue(reply('not json')))).toMatch(/could not be made/)
  })

  it.each([
    [401, 'invalid x-api-key', /not accepted/],
    [429, 'slow down', /busy/],
    [400, 'Your credit balance is too low', /no credit/],
    [529, 'overloaded', /could not be reached/],
  ])('explains a %i', async (status, message, expected) => {
    const error = Anthropic.APIError.generate(status, { error: { message } }, message, new Headers())
    expect(await failure(vi.fn().mockRejectedValue(error))).toMatch(expected)
  })

  it('explains a timeout', async () => {
    expect(await failure(vi.fn().mockRejectedValue(new Anthropic.APIUserAbortError()))).toMatch(/too long/)
  })

  it('says it is not set up when there is no key', async () => {
    // The SDK's own refusal. Not a real client: one would pick up a Claude
    // sign-in on whichever machine runs this.
    const error = new Anthropic.CredentialsError('Could not resolve authentication method.')
    expect(await failure(vi.fn().mockRejectedValue(error))).toBe(NOT_SET_UP)
  })

  it('only treats a missing key as final in production', () => {
    expect(agendaAiMissingKey({ NODE_ENV: 'production' })).toBe(true)
    expect(agendaAiMissingKey({ NODE_ENV: 'production', ANTHROPIC_API_KEY: 'k' })).toBe(false)
    expect(agendaAiMissingKey({ NODE_ENV: 'development' })).toBe(false)
  })
})
