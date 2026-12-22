// Event ideas: what the committee lists, how the family's votes rank them,
// and which ones count as winners.
//
// Pure, so the ranking rules can be tested without a database. The database
// (045) is what enforces who may vote and until when; this module only decides
// how the results read.

import { isCommitteeRole } from '@/lib/roles'

export const IDEA_CATEGORIES = [
  'outdoor',
  'food',
  'sightseeing',
  'kids',
  'entertainment',
  'other',
] as const

export type IdeaCategory = (typeof IDEA_CATEGORIES)[number]

export const CATEGORY_LABEL: Record<IdeaCategory, string> = {
  outdoor: 'Outdoor',
  food: 'Food',
  sightseeing: 'Sightseeing',
  kids: 'Kids',
  entertainment: 'Entertainment',
  other: 'Other',
}

/** 0 free, 1 $, 2 $$, 3 $$$ — the same numbers the database stores. */
export const PRICE_LEVELS = [0, 1, 2, 3] as const
export type PriceLevel = (typeof PRICE_LEVELS)[number]

export function priceLabel(level: number): string {
  return level <= 0 ? 'Free' : '$'.repeat(Math.min(level, 3))
}

export const DEFAULT_WINNER_COUNT = 5
export const MAX_WINNER_COUNT = 20

export type Idea = {
  id: string
  title: string
  description: string | null
  category: IdeaCategory
  price_level: number
  location_name: string | null
  url: string | null
  promoted_sub_event_id: string | null
  /** Set when the committee puts the idea on the finalized list (046). */
  finalized_at: string | null
  created_at: string
}

export type RankedIdea = Idea & {
  votes: number
  /** 1-based; ideas with the same number of votes share a rank. */
  rank: number
  isWinner: boolean
}

/**
 * Orders ideas by votes and marks the winners.
 *
 * The top `winnerCount` are winners, and so is anything tied with the last of
 * them: if the committee asked for five and the fifth and sixth both have
 * eight votes, telling one family their pick lost on a coin toss is worse
 * than showing six. An idea nobody voted for is never a winner, however short
 * the list.
 *
 * Ties are listed oldest first, so the order does not shuffle between visits.
 */
export function rankIdeas(
  ideas: Idea[],
  votes: Record<string, number>,
  winnerCount: number
): RankedIdea[] {
  const sorted = ideas
    .map((idea) => ({ ...idea, votes: votes[idea.id] ?? 0 }))
    .sort(
      (a, b) =>
        b.votes - a.votes ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id)
    )

  const cutoff = Math.max(1, Math.floor(winnerCount))
  const lastWinnerVotes = sorted.length >= cutoff ? sorted[cutoff - 1].votes : 0

  let rank = 0
  let previousVotes: number | null = null
  return sorted.map((idea, index) => {
    if (idea.votes !== previousVotes) {
      rank = index + 1
      previousVotes = idea.votes
    }
    const isWinner = idea.votes > 0 && (index < cutoff || idea.votes === lastWinnerVotes)
    return { ...idea, rank, isWinner }
  })
}

export type IdeaFilter = {
  category: IdeaCategory | 'all'
  /** Show ideas at this price level or cheaper; null for any price. */
  maxPrice: number | null
}

export const NO_FILTER: IdeaFilter = { category: 'all', maxPrice: null }

export function filterIdeas<T extends Idea>(ideas: T[], filter: IdeaFilter): T[] {
  return ideas.filter(
    (idea) =>
      (filter.category === 'all' || idea.category === filter.category) &&
      (filter.maxPrice === null || idea.price_level <= filter.maxPrice)
  )
}

/** Who votes on a reunion's ideas (046). Fixed once the list is sent out. */
export const IDEA_VOTERS = ['everyone', 'committee'] as const
export type IdeaVoters = (typeof IDEA_VOTERS)[number]

export const VOTERS_LABEL: Record<IdeaVoters, string> = {
  everyone: 'The whole family',
  committee: 'Only the committee',
}

export function isIdeaVoters(value: unknown): value is IdeaVoters {
  return (IDEA_VOTERS as readonly unknown[]).includes(value)
}

export type VotingStatus =
  | { state: 'not_sent'; open: false; closesAt: string | null }
  | { state: 'open'; open: true; closesAt: string | null }
  | { state: 'closed'; open: false; closedAt: string }

/**
 * Matches idea_voting_open() in 046: nothing is open until the committee sends
 * the list out; after that no date means open, and it closes from the date on.
 */
export function votingStatus(
  { openedAt, closesAt }: { openedAt: string | null; closesAt: string | null },
  now: Date = new Date()
): VotingStatus {
  if (!openedAt) return { state: 'not_sent', open: false, closesAt }
  if (!closesAt || new Date(closesAt).getTime() > now.getTime()) {
    return { state: 'open', open: true, closesAt }
  }
  return { state: 'closed', open: false, closedAt: closesAt }
}

/** Whether this person may vote: voting is open and they are in the audience. */
export function canVote(status: VotingStatus, voters: IdeaVoters, isCommittee: boolean): boolean {
  return status.open && (voters === 'everyone' || isCommittee)
}

/** A family member and the ideas they voted for, as the page reads them. */
export type VoterRow = {
  id: string
  name: string
  role: string
  /** Null until they sign up; without a login there is no way to vote. */
  auth_user_id: string | null
  idea_votes: { idea_id: string }[]
}

export type VoterSummary = {
  voted: { id: string; name: string; picks: string[] }[]
  notVoted: { id: string; name: string }[]
  /** People in the audience who have no login yet, so cannot vote. */
  withoutLogin: number
}

/**
 * Who has voted, for what, and who still could. For the committee only: the
 * database (049) gives anyone else just their own votes.
 *
 * Anyone with a vote is listed even if they have since left the audience,
 * because their vote still counts in the totals.
 */
export function voterSummary(
  members: VoterRow[],
  ideas: Pick<Idea, 'id' | 'title'>[],
  voters: IdeaVoters
): VoterSummary {
  const titles = new Map(ideas.map((idea) => [idea.id, idea.title]))
  const summary: VoterSummary = { voted: [], notVoted: [], withoutLogin: 0 }

  for (const { id, name, role, auth_user_id, idea_votes } of [...members].sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    const picks = idea_votes
      .map((vote) => titles.get(vote.idea_id))
      .filter((title): title is string => title !== undefined)
      .sort((a, b) => a.localeCompare(b))

    if (picks.length > 0) summary.voted.push({ id, name, picks })
    else if (voters === 'committee' && !isCommitteeRole(role)) continue
    else if (auth_user_id) summary.notVoted.push({ id, name })
    else summary.withoutLogin += 1
  }
  return summary
}

/** The finalized list, in the order things were chosen. */
export function finalizedIdeas<T extends Idea>(ideas: T[]): T[] {
  return ideas
    .filter((idea) => idea.finalized_at)
    .sort(
      (a, b) =>
        (a.finalized_at as string).localeCompare(b.finalized_at as string) ||
        a.id.localeCompare(b.id)
    )
}

/** Winners not yet on the finalized list — what "Move winners" would add. */
export function winnersToFinalize(ideas: RankedIdea[]): RankedIdea[] {
  return ideas.filter((idea) => idea.isWinner && !idea.finalized_at)
}

/**
 * The notice and email that go out when the list is sent.
 *
 * `closesLabel` is the closing time as the sender's browser wrote it, in their
 * own time zone; the server has no better idea of which zone the family is in.
 */
export function votingInvite({
  reunionName,
  ideaCount,
  closesLabel,
}: {
  reunionName: string
  ideaCount: number
  closesLabel: string | null
}): { title: string; body: string } {
  const things = ideaCount === 1 ? '1 idea' : `${ideaCount} ideas`
  const until = closesLabel ? ` Voting closes ${closesLabel}.` : ''
  return {
    title: `Vote on activities for ${reunionName}`,
    body:
      `The committee has put together ${things} for things to do at ${reunionName}. ` +
      `Vote for the ones you would come to — the most popular go on the agenda.${until}`,
  }
}

export type IdeaInput = {
  title: string
  description: string | null
  category: IdeaCategory
  price_level: PriceLevel
  location_name: string | null
  url: string | null
}

/**
 * Reads and checks the idea form. Returns a message to show instead of saving
 * when something is wrong, so the committee hears it in words rather than as a
 * constraint name.
 */
export function parseIdeaForm(formData: FormData): IdeaInput | { error: string } {
  const text = (key: string) => ((formData.get(key) as string | null) ?? '').trim()

  const title = text('title')
  if (!title) return { error: 'Give the idea a name.' }
  if (title.length > 120) return { error: 'Keep the name under 120 characters.' }

  const description = text('description')
  if (description.length > 2000) return { error: 'Keep the description under 2,000 characters.' }

  const rawCategory = text('category') || 'other'
  if (!(IDEA_CATEGORIES as readonly string[]).includes(rawCategory)) {
    return { error: 'Pick a category from the list.' }
  }

  const price = Number.parseInt(text('price_level') || '0', 10)
  if (!(PRICE_LEVELS as readonly number[]).includes(price)) {
    return { error: 'Pick a price level from the list.' }
  }

  let url = text('url')
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`
  if (url) {
    try {
      new URL(url)
    } catch {
      return { error: 'That link does not look like a web address.' }
    }
  }

  return {
    title,
    description: description || null,
    category: rawCategory as IdeaCategory,
    price_level: price as PriceLevel,
    location_name: text('location_name') || null,
    url: url || null,
  }
}
