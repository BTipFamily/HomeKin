import { describe, expect, it } from 'vitest'
import {
  canVote,
  filterIdeas,
  finalizedIdeas,
  parseIdeaForm,
  priceLabel,
  rankIdeas,
  voterSummary,
  votingInvite,
  votingStatus,
  winnersToFinalize,
  type Idea,
  type VoterRow,
} from '@/lib/event-ideas'

function idea(id: string, overrides: Partial<Idea> = {}): Idea {
  return {
    id,
    title: `Idea ${id}`,
    description: null,
    category: 'other',
    price_level: 0,
    location_name: null,
    url: null,
    promoted_sub_event_id: null,
    finalized_at: null,
    created_at: `2027-01-0${id}T00:00:00Z`,
    ...overrides,
  }
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

describe('rankIdeas', () => {
  const ideas = ['1', '2', '3', '4', '5'].map((id) => idea(id))

  it('orders by votes, most first', () => {
    const ranked = rankIdeas(ideas, { '3': 4, '1': 2, '5': 7 }, 5)
    expect(ranked.map((i) => i.id)).toEqual(['5', '3', '1', '2', '4'])
    expect(ranked.map((i) => i.votes)).toEqual([7, 4, 2, 0, 0])
  })

  it('marks the top N as winners', () => {
    const ranked = rankIdeas(ideas, { '1': 5, '2': 4, '3': 3, '4': 2, '5': 1 }, 2)
    expect(ranked.filter((i) => i.isWinner).map((i) => i.id)).toEqual(['1', '2'])
  })

  it('counts every idea tied with the last winner', () => {
    const ranked = rankIdeas(ideas, { '1': 5, '2': 3, '3': 3, '4': 3, '5': 1 }, 2)
    expect(ranked.filter((i) => i.isWinner).map((i) => i.id)).toEqual(['1', '2', '3', '4'])
  })

  it('gives tied ideas the same rank', () => {
    const ranked = rankIdeas(ideas, { '1': 5, '2': 3, '3': 3, '4': 1 }, 5)
    expect(ranked.map((i) => i.rank)).toEqual([1, 2, 2, 4, 5])
  })

  it('never calls an idea with no votes a winner', () => {
    const ranked = rankIdeas(ideas, { '1': 1 }, 5)
    expect(ranked.filter((i) => i.isWinner).map((i) => i.id)).toEqual(['1'])
    expect(rankIdeas(ideas, {}, 5).some((i) => i.isWinner)).toBe(false)
  })

  it('lists ties oldest first so the order is stable', () => {
    const ranked = rankIdeas([idea('3'), idea('1'), idea('2')], {}, 5)
    expect(ranked.map((i) => i.id)).toEqual(['1', '2', '3'])
  })

  it('treats a winner count below one as one', () => {
    const ranked = rankIdeas(ideas, { '1': 2, '2': 1 }, 0)
    expect(ranked.filter((i) => i.isWinner).map((i) => i.id)).toEqual(['1'])
  })
})

describe('filterIdeas', () => {
  const ideas = [
    idea('1', { category: 'food', price_level: 0 }),
    idea('2', { category: 'food', price_level: 3 }),
    idea('3', { category: 'outdoor', price_level: 1 }),
  ]

  it('keeps everything with no filter', () => {
    expect(filterIdeas(ideas, { category: 'all', maxPrice: null })).toHaveLength(3)
  })

  it('filters by category', () => {
    expect(filterIdeas(ideas, { category: 'food', maxPrice: null }).map((i) => i.id)).toEqual([
      '1',
      '2',
    ])
  })

  it('filters to a price level or cheaper', () => {
    expect(filterIdeas(ideas, { category: 'all', maxPrice: 1 }).map((i) => i.id)).toEqual([
      '1',
      '3',
    ])
    expect(filterIdeas(ideas, { category: 'food', maxPrice: 0 }).map((i) => i.id)).toEqual(['1'])
  })
})

describe('votingStatus', () => {
  const now = new Date('2027-03-01T12:00:00Z')
  const sent = '2027-02-01T00:00:00Z'

  it('is not open until the list is sent, whatever the closing date', () => {
    expect(votingStatus({ openedAt: null, closesAt: null }, now)).toEqual({
      state: 'not_sent',
      open: false,
      closesAt: null,
    })
    expect(votingStatus({ openedAt: null, closesAt: '2027-04-01T00:00:00Z' }, now).open).toBe(false)
  })

  it('is open once sent with no closing date', () => {
    expect(votingStatus({ openedAt: sent, closesAt: null }, now)).toEqual({
      state: 'open',
      open: true,
      closesAt: null,
    })
  })

  it('is open before the closing date and closed from it on', () => {
    expect(votingStatus({ openedAt: sent, closesAt: '2027-03-01T12:00:01Z' }, now).open).toBe(true)
    expect(votingStatus({ openedAt: sent, closesAt: '2027-03-01T12:00:00Z' }, now).state).toBe('closed')
    expect(votingStatus({ openedAt: sent, closesAt: '2027-02-15T00:00:00Z' }, now).open).toBe(false)
  })
})

describe('canVote', () => {
  const open = votingStatus({ openedAt: '2027-01-01T00:00:00Z', closesAt: null })
  const notSent = votingStatus({ openedAt: null, closesAt: null })

  it('lets everyone vote on a family list and only the committee on a committee list', () => {
    expect(canVote(open, 'everyone', false)).toBe(true)
    expect(canVote(open, 'committee', false)).toBe(false)
    expect(canVote(open, 'committee', true)).toBe(true)
  })

  it('lets nobody vote before the list is sent', () => {
    expect(canVote(notSent, 'everyone', true)).toBe(false)
  })
})

describe('voterSummary', () => {
  const ideas = [idea('1', { title: 'Hike' }), idea('2', { title: 'Aquarium' })]
  const person = (name: string, overrides: Partial<VoterRow> = {}): VoterRow => ({
    id: name,
    name,
    role: 'member',
    auth_user_id: `login-${name}`,
    idea_votes: [],
    ...overrides,
  })
  const votesFor = (...ids: string[]) => ids.map((idea_id) => ({ idea_id }))

  it('lists voters with their picks by name, then who has not voted', () => {
    const summary = voterSummary(
      [
        person('Zoe'),
        person('Mia', { idea_votes: votesFor('1', '2') }),
        person('Cal'),
        person('Ada', { idea_votes: votesFor('1') }),
      ],
      ideas,
      'everyone'
    )
    expect(summary.voted).toEqual([
      { id: 'Ada', name: 'Ada', picks: ['Hike'] },
      { id: 'Mia', name: 'Mia', picks: ['Aquarium', 'Hike'] },
    ])
    expect(summary.notVoted.map((p) => p.name)).toEqual(['Cal', 'Zoe'])
  })

  it('counts people with no login apart, since they cannot vote', () => {
    const summary = voterSummary([person('Kid', { auth_user_id: null }), person('Cal')], ideas, 'everyone')
    expect(summary.withoutLogin).toBe(1)
    expect(summary.notVoted.map((p) => p.name)).toEqual(['Cal'])
  })

  it('leaves out members who were not asked when only the committee votes', () => {
    const summary = voterSummary(
      [person('Mia'), person('Kid', { auth_user_id: null }), person('Tess', { role: 'treasurer' })],
      ideas,
      'committee'
    )
    expect(summary).toEqual({ voted: [], notVoted: [{ id: 'Tess', name: 'Tess' }], withoutLogin: 0 })
  })

  it('keeps a voter who has since left the committee, and never passes on login ids', () => {
    const summary = voterSummary([person('Mia', { idea_votes: votesFor('1') })], ideas, 'committee')
    expect(summary.voted.map((p) => p.name)).toEqual(['Mia'])
    expect(JSON.stringify(summary)).not.toContain('login-')
  })

  it('ignores votes for ideas that are not in this reunion', () => {
    const summary = voterSummary([person('Mia', { idea_votes: votesFor('99') })], ideas, 'everyone')
    expect(summary.voted).toEqual([])
    expect(summary.notVoted.map((p) => p.name)).toEqual(['Mia'])
  })
})

describe('the finalized list', () => {
  it('keeps the order things were chosen in', () => {
    const list = finalizedIdeas([
      idea('1', { finalized_at: '2027-03-02T00:00:00Z' }),
      idea('2'),
      idea('3', { finalized_at: '2027-03-01T00:00:00Z' }),
    ])
    expect(list.map((i) => i.id)).toEqual(['3', '1'])
  })

  it('offers to move only winners not already on it', () => {
    const ranked = rankIdeas(
      [idea('1', { finalized_at: '2027-03-01T00:00:00Z' }), idea('2'), idea('3')],
      { '1': 3, '2': 2 },
      5
    )
    expect(winnersToFinalize(ranked).map((i) => i.id)).toEqual(['2'])
  })
})

describe('votingInvite', () => {
  it('names the reunion, counts the ideas and gives the closing time when there is one', () => {
    const invite = votingInvite({ reunionName: 'Lake Reunion', ideaCount: 4, closesLabel: 'Fri, Jun 4, 5:00 PM EDT' })
    expect(invite.title).toBe('Vote on activities for Lake Reunion')
    expect(invite.body).toContain('4 ideas')
    expect(invite.body).toContain('Voting closes Fri, Jun 4, 5:00 PM EDT.')
  })

  it('leaves the closing sentence out without a date', () => {
    const invite = votingInvite({ reunionName: 'R', ideaCount: 1, closesLabel: null })
    expect(invite.body).toContain('1 idea ')
    expect(invite.body).not.toContain('closes')
  })
})

describe('priceLabel', () => {
  it('reads free and one to three dollar signs', () => {
    expect([0, 1, 2, 3].map(priceLabel)).toEqual(['Free', '$', '$$', '$$$'])
  })
})

describe('parseIdeaForm', () => {
  it('reads a complete idea', () => {
    expect(
      parseIdeaForm(
        form({
          title: '  Lake hike ',
          description: 'Two miles, flat',
          category: 'outdoor',
          price_level: '1',
          location_name: 'Lake Lure',
          url: 'example.com/trail',
        })
      )
    ).toEqual({
      title: 'Lake hike',
      description: 'Two miles, flat',
      category: 'outdoor',
      price_level: 1,
      location_name: 'Lake Lure',
      url: 'https://example.com/trail',
    })
  })

  it('defaults to other and free, and turns blanks into nulls', () => {
    expect(parseIdeaForm(form({ title: 'Bowling' }))).toEqual({
      title: 'Bowling',
      description: null,
      category: 'other',
      price_level: 0,
      location_name: null,
      url: null,
    })
  })

  it('refuses a missing name, an unknown category or price, and a long name', () => {
    expect(parseIdeaForm(form({ title: '  ' }))).toHaveProperty('error')
    expect(parseIdeaForm(form({ title: 'X', category: 'nightlife' }))).toHaveProperty('error')
    expect(parseIdeaForm(form({ title: 'X', price_level: '4' }))).toHaveProperty('error')
    expect(parseIdeaForm(form({ title: 'x'.repeat(121) }))).toHaveProperty('error')
  })
})
