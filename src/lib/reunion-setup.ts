// The order a new reunion is set up in, as a checklist for the committee.
//
//   Planning (place and dates) → Ideas (gather, send out, vote) → Finalized
//   list → Agenda → Share with the family
//
// Advisory, like the stage (reunion-phase.ts): nothing is locked behind a step,
// because real committees skip around. Each step is worked out from what is
// already stored, so the list never needs ticking by hand and cannot drift.
//
// Pure, so the rules can be tested without a database.

export type SetupStepId =
  | 'place_dates'
  | 'ideas'
  | 'send_voting'
  | 'voting_closed'
  | 'finalized'
  | 'agenda'
  | 'share'

export type SetupStep = {
  id: SetupStepId
  label: string
  /** What doing it involves, in a few words. */
  hint: string
  /** Section to open, relative to /reunion/[id]. */
  path: string
  done: boolean
}

export type SetupFacts = {
  startDate: string | null
  endDate: string | null
  locationName: string | null
  ideaCount: number
  votingOpenedAt: string | null
  votingClosesAt: string | null
  finalizedCount: number
  /** Finalized ideas that have become events. */
  finalizedOnAgenda: number
  eventCount: number
  /** reunions.agenda_published_at: when the committee shared the agenda (047). */
  agendaPublishedAt: string | null
}

export function setupSteps(facts: SetupFacts, now: Date = new Date()): SetupStep[] {
  const sent = Boolean(facts.votingOpenedAt)
  const closed =
    sent && Boolean(facts.votingClosesAt) && new Date(facts.votingClosesAt as string) <= now

  return [
    {
      id: 'place_dates',
      label: 'Set the place and dates',
      hint: 'Where the reunion is and which days.',
      path: 'planning',
      done: Boolean(facts.startDate && facts.endDate && facts.locationName),
    },
    {
      id: 'ideas',
      label: 'Gather activity ideas',
      hint: 'Outings, food, games, things for the kids.',
      path: 'ideas',
      done: facts.ideaCount > 0,
    },
    {
      id: 'send_voting',
      label: 'Send the ideas out for voting',
      hint: 'To the whole family or just the committee.',
      path: 'ideas',
      done: sent,
    },
    {
      id: 'voting_closed',
      label: 'Close voting',
      hint: 'Set a closing date so the winners are settled.',
      path: 'ideas',
      done: closed,
    },
    {
      id: 'finalized',
      label: 'Move the winners to the finalized list',
      hint: 'The activities that will happen.',
      path: 'ideas',
      done: facts.finalizedCount > 0,
    },
    {
      id: 'agenda',
      label: 'Build the agenda',
      hint: 'Give each finalized activity its day, time and cost.',
      path: 'agenda',
      done:
        facts.eventCount > 0 &&
        (facts.finalizedCount === 0 || facts.finalizedOnAgenda >= facts.finalizedCount),
    },
    {
      id: 'share',
      label: 'Share it with the family',
      hint: 'Review the agenda, then share it so families can sign up.',
      path: 'agenda',
      done: Boolean(facts.agendaPublishedAt),
    },
  ]
}

/** The first step not yet done, or null when the whole list is. */
export function nextSetupStep(steps: SetupStep[]): SetupStep | null {
  return steps.find((s) => !s.done) ?? null
}
