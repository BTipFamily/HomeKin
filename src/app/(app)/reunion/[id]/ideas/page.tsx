import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Button } from '@/components/ui/button'
import { ArrowLeft } from 'lucide-react'
import {
  DEFAULT_WINNER_COUNT,
  isIdeaVoters,
  rankIdeas,
  voterSummary,
  votingStatus,
  type Idea,
  type VoterRow,
  type VoterSummary,
} from '@/lib/event-ideas'
import { IdeasBoard } from './ideas-board'

interface IdeasPageProps {
  params: Promise<{ id: string }>
}

/**
 * Things the family could do at the reunion, and how they voted.
 *
 * The committee gathers ideas, sends the list out for voting (to the whole
 * family or only the committee), and moves the winners to a finalized list,
 * where each one gets its date, time and cost and goes on the agenda.
 */
export default async function IdeasPage({ params }: IdeasPageProps) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: member } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const { data: reunion } = await supabase
    .from('reunions')
    .select(
      'id, name, ideas_voting_closes_at, ideas_voting_opened_at, ideas_winner_count, ideas_voters, agenda_published_at'
    )
    .eq('id', id)
    .single()
  if (!reunion) notFound()

  const { data: ideaRows } = await supabase
    .from('reunion_ideas')
    .select(
      'id, title, description, category, price_level, location_name, url, promoted_sub_event_id, finalized_at, created_at'
    )
    .eq('reunion_id', id)

  const ideas = (ideaRows ?? []) as Idea[]
  const ideaIds = ideas.map((i) => i.id)

  const [{ data: countRows }, { data: myVoteRows }] = await Promise.all([
    supabase.rpc('idea_vote_counts', { p_reunion: id }),
    ideaIds.length > 0
      ? supabase.from('idea_votes').select('idea_id').eq('member_id', member.id).in('idea_id', ideaIds)
      : Promise.resolve({ data: [] as { idea_id: string }[] }),
  ])

  const votes = Object.fromEntries(
    ((countRows ?? []) as { idea_id: string; votes: number }[]).map((row) => [
      row.idea_id,
      Number(row.votes),
    ])
  )
  const winnerCount = (reunion.ideas_winner_count as number | null) ?? DEFAULT_WINNER_COUNT
  // Until the agenda is shared its events are hidden from the family (047),
  // so a member gets no "On the agenda" link that would lead nowhere.
  const showAgendaLinks = isCommitteeRole(member.role) || Boolean(reunion.agenda_published_at)
  const ranked = rankIdeas(
    showAgendaLinks ? ideas : ideas.map((idea) => ({ ...idea, promoted_sub_event_id: null })),
    votes,
    winnerCount
  )
  const voters = isIdeaVoters(reunion.ideas_voters) ? reunion.ideas_voters : 'everyone'

  // Names go to the committee only. One row per person with their votes nested,
  // so a big family's votes stay under the API's 1,000-row limit. Boiled down
  // here so no login ids reach the browser.
  let voterList: VoterSummary | null = null
  if (isCommitteeRole(member.role) && reunion.ideas_voting_opened_at && ideaIds.length > 0) {
    const { data: voterRows, error } = await supabase
      .from('members')
      .select('id, name, role, auth_user_id, idea_votes(idea_id)')
      .in('idea_votes.idea_id', ideaIds)
    if (error) console.error('Could not load who voted:', error.message)
    else voterList = voterSummary((voterRows ?? []) as VoterRow[], ideas, voters)
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <Button variant="ghost" size="sm" asChild className="-ml-2 mb-1">
        <Link href={`/reunion/${id}`}>
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          {reunion.name}
        </Link>
      </Button>
      <h1 className="text-2xl font-bold">Ideas</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        Things we could do at {reunion.name}. The most popular go on the finalized list, then
        onto the agenda.
      </p>

      <IdeasBoard
        reunionId={id}
        ideas={ranked}
        myVotes={((myVoteRows ?? []) as { idea_id: string }[]).map((v) => v.idea_id)}
        canManage={isCommitteeRole(member.role)}
        voting={votingStatus({
          openedAt: reunion.ideas_voting_opened_at as string | null,
          closesAt: reunion.ideas_voting_closes_at as string | null,
        })}
        voters={voters}
        winnerCount={winnerCount}
        voterList={voterList}
      />
    </div>
  )
}
