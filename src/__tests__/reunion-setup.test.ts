import { describe, expect, it } from 'vitest'
import { nextSetupStep, setupSteps, type SetupFacts } from '@/lib/reunion-setup'

const now = new Date('2027-03-01T12:00:00Z')

const blank: SetupFacts = {
  startDate: null,
  endDate: null,
  locationName: null,
  ideaCount: 0,
  votingOpenedAt: null,
  votingClosesAt: null,
  finalizedCount: 0,
  finalizedOnAgenda: 0,
  eventCount: 0,
  agendaPublishedAt: null,
}

const done = (facts: SetupFacts) =>
  Object.fromEntries(setupSteps(facts, now).map((s) => [s.id, s.done]))

describe('setupSteps', () => {
  it('runs Planning, then Ideas, then the agenda, then sharing', () => {
    expect(setupSteps(blank, now).map((s) => s.path)).toEqual([
      'planning',
      'ideas',
      'ideas',
      'ideas',
      'ideas',
      'agenda',
      'agenda',
    ])
  })

  it('starts with nothing done and points at the place and dates', () => {
    expect(Object.values(done(blank)).every((d) => !d)).toBe(true)
    expect(nextSetupStep(setupSteps(blank, now))?.id).toBe('place_dates')
  })

  it('needs both dates and the place for the first step', () => {
    expect(done({ ...blank, startDate: '2027-07-01', locationName: 'Lake Lure' }).place_dates).toBe(false)
    expect(
      done({ ...blank, startDate: '2027-07-01', endDate: '2027-07-04', locationName: 'Lake Lure' })
        .place_dates
    ).toBe(true)
  })

  it('counts voting as closed only once sent and past its closing date', () => {
    const sent = { ...blank, ideaCount: 3, votingOpenedAt: '2027-02-01T00:00:00Z' }
    expect(done(sent).send_voting).toBe(true)
    expect(done(sent).voting_closed).toBe(false)
    expect(done({ ...sent, votingClosesAt: '2027-04-01T00:00:00Z' }).voting_closed).toBe(false)
    expect(done({ ...sent, votingClosesAt: '2027-02-15T00:00:00Z' }).voting_closed).toBe(true)
    expect(done({ ...blank, votingClosesAt: '2027-02-15T00:00:00Z' }).voting_closed).toBe(false)
  })

  it('counts the agenda as built once every finalized activity is on it', () => {
    const chosen = { ...blank, finalizedCount: 3, eventCount: 2, finalizedOnAgenda: 2 }
    expect(done(chosen).agenda).toBe(false)
    expect(done({ ...chosen, finalizedOnAgenda: 3 }).agenda).toBe(true)
    expect(done({ ...blank, eventCount: 1 }).agenda).toBe(true)
  })

  it('counts the agenda as shared once the committee has shared it', () => {
    expect(done(blank).share).toBe(false)
    expect(done({ ...blank, agendaPublishedAt: '2027-05-01T12:00:00Z' }).share).toBe(true)
  })

  it('has no next step when everything is done', () => {
    const all: SetupFacts = {
      startDate: '2027-07-01',
      endDate: '2027-07-04',
      locationName: 'Lake Lure',
      ideaCount: 4,
      votingOpenedAt: '2027-02-01T00:00:00Z',
      votingClosesAt: '2027-02-15T00:00:00Z',
      finalizedCount: 2,
      finalizedOnAgenda: 2,
      eventCount: 2,
      agendaPublishedAt: '2027-05-01T12:00:00Z',
    }
    expect(nextSetupStep(setupSteps(all, now))).toBeNull()
  })
})
