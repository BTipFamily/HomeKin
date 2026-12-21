'use server'

import { revalidatePath } from 'next/cache'
import { isCommitteeRole } from '@/lib/roles'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { sendBulkEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/email-layout'
import { withFamilyParam } from '@/lib/family'
import { actionError, actionSuccess, failedWith, type ActionState } from '@/lib/action-state'
import {
  DEFAULT_WINNER_COUNT,
  MAX_WINNER_COUNT,
  isIdeaVoters,
  parseIdeaForm,
  rankIdeas,
  votingInvite,
  winnersToFinalize,
  type Idea,
  type IdeaVoters,
} from '@/lib/event-ideas'

// Event ideas (045). Every write goes through the caller's own session, so the
// database's policies decide: only the committee adds, edits and removes
// ideas, and a vote lands only while voting is open. The checks here are for
// a readable message, not for safety.
//
// These return an ActionState rather than throwing: a thrown Server Action
// loses its message in production (see action-state.ts).

async function currentMember() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Please sign in again.')

  // RLS returns the caller's row in the active family only.
  const { data: member } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) throw new Error('Your profile could not be found.')
  return { supabase, member: member as { id: string; role: string } }
}

async function requireCommittee() {
  const ctx = await currentMember()
  if (!isCommitteeRole(ctx.member.role)) {
    throw new Error('Only the organizers can add or change ideas.')
  }
  return ctx
}

function refresh(reunionId: string) {
  revalidatePath(`/reunion/${reunionId}/ideas`)
}

export async function addIdea(reunionId: string, formData: FormData): Promise<ActionState> {
  try {
    const { supabase, member } = await requireCommittee()
    const input = parseIdeaForm(formData)
    if ('error' in input) return actionError(input.error)

    const { error } = await supabase
      .from('reunion_ideas')
      .insert({ reunion_id: reunionId, created_by: member.id, ...input })
    if (error) throw new Error(error.message)
  } catch (e) {
    return failedWith(e, 'The idea could not be added.')
  }
  refresh(reunionId)
  return actionSuccess('Idea added.')
}

export async function updateIdea(
  ideaId: string,
  reunionId: string,
  formData: FormData
): Promise<ActionState> {
  try {
    const { supabase } = await requireCommittee()
    const input = parseIdeaForm(formData)
    if ('error' in input) return actionError(input.error)

    const { data, error } = await supabase
      .from('reunion_ideas')
      .update(input)
      .eq('id', ideaId)
      .select('id')
    if (error) throw new Error(error.message)
    if (!data || data.length === 0) return actionError('That idea could not be found.')
  } catch (e) {
    return failedWith(e, 'The idea could not be saved.')
  }
  refresh(reunionId)
  return actionSuccess('Idea saved.')
}

export async function removeIdea(ideaId: string, reunionId: string): Promise<ActionState> {
  try {
    const { supabase } = await requireCommittee()
    const { error } = await supabase.from('reunion_ideas').delete().eq('id', ideaId)
    if (error) throw new Error(error.message)
  } catch (e) {
    return failedWith(e, 'The idea could not be removed.')
  }
  refresh(reunionId)
  return actionSuccess('Idea removed.')
}

/**
 * Casts or takes back this member's vote, the same delete-then-insert shape as
 * toggleLocationVote: the primary key is the one-vote rule, so a double tap
 * ends with one vote, not two.
 */
export async function toggleIdeaVote(
  ideaId: string,
  reunionId: string
): Promise<ActionState & { voted?: boolean }> {
  let voted: boolean
  try {
    const { supabase, member } = await currentMember()

    const [{ data: open }, { data: allowed }] = await Promise.all([
      supabase.rpc('idea_voting_open', { p_idea: ideaId }),
      supabase.rpc('idea_vote_allowed', { p_idea: ideaId }),
    ])
    if (!open) return actionError('Voting on ideas is not open.')
    if (!allowed) return actionError('Only the committee votes on these ideas.')

    const { data: removed, error: deleteError } = await supabase
      .from('idea_votes')
      .delete()
      .eq('idea_id', ideaId)
      .eq('member_id', member.id)
      .select('idea_id')
    if (deleteError) throw new Error(deleteError.message)

    if (removed && removed.length > 0) {
      voted = false
    } else {
      const { error: insertError } = await supabase
        .from('idea_votes')
        .insert({ idea_id: ideaId, member_id: member.id })
      // 23505: the vote is already there. 42501: voting closed in between.
      if (insertError?.code === '42501') return actionError('Voting on ideas has closed.')
      if (insertError && insertError.code !== '23505') throw new Error(insertError.message)
      voted = true
    }
  } catch (e) {
    return failedWith(e, 'Your vote could not be saved.')
  }
  refresh(reunionId)
  return { ...actionSuccess(), voted }
}

export type VotingSettings = {
  /** ISO timestamp from the browser, so it already carries the sender's time zone; null for no closing date. */
  closesAt: string | null
  winnerCount: number
  voters: IdeaVoters
}

function checkSettings(settings: VotingSettings): string | null {
  if (settings.closesAt && Number.isNaN(new Date(settings.closesAt).getTime())) {
    return 'That closing date could not be read.'
  }
  const count = Math.floor(settings.winnerCount)
  if (!Number.isFinite(count) || count < 1 || count > MAX_WINNER_COUNT) {
    return `Pick between 1 and ${MAX_WINNER_COUNT} winners.`
  }
  if (!isIdeaVoters(settings.voters)) return 'Pick who votes from the list.'
  return null
}

async function saveSettings(
  supabase: Awaited<ReturnType<typeof createClient>>,
  reunionId: string,
  settings: VotingSettings
) {
  const { error } = await supabase.rpc('set_idea_voting', {
    p_reunion: reunionId,
    p_closes_at: settings.closesAt,
    p_winner_count: Math.floor(settings.winnerCount),
    p_voters: settings.voters,
  })
  if (error) throw new Error(error.message)
}

/** Sets the closing date, the number of winners and, before sending, who votes. */
export async function setIdeaVoting(
  reunionId: string,
  settings: VotingSettings
): Promise<ActionState> {
  try {
    const { supabase } = await requireCommittee()
    const problem = checkSettings(settings)
    if (problem) return actionError(problem)
    await saveSettings(supabase, reunionId, settings)
  } catch (e) {
    return failedWith(e, 'The voting settings could not be saved.')
  }
  refresh(reunionId)
  return actionSuccess('Voting settings saved.')
}

function votingEmailHtml(
  title: string,
  body: string,
  reunionName: string,
  ideasUrl: string
): string {
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;">
      <p style="font-size:13px;color:#666;margin:0 0 4px;">${escapeHtml(reunionName)}</p>
      <h1 style="font-size:20px;margin:0 0 16px;">${escapeHtml(title)}</h1>
      <p style="font-size:15px;line-height:1.6;margin:0 0 14px;">${escapeHtml(body)}</p>
      <p style="margin:24px 0 0;">
        <a href="${ideasUrl}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;font-size:14px;">
          Vote now
        </a>
      </p>
    </div>
  `
}

/**
 * Sends the list out: saves the settings, opens voting, posts the notice in
 * the app (when the whole family votes) and emails whoever votes.
 *
 * The database opens voting only once (open_idea_voting), and the email goes
 * only when this call was the one that opened it, so a double press or a
 * second organizer pressing at the same time does not email the family twice.
 * As with announcements, voting stays open whatever happens to the email.
 */
export async function sendIdeasForVoting(
  reunionId: string,
  settings: VotingSettings,
  closesLabel: string | null
): Promise<ActionState> {
  let delivered = 0
  let failed = 0
  let recipients = 0
  let firstError: string | undefined
  let notConfigured = false
  let voters: IdeaVoters = settings.voters
  try {
    const { supabase } = await requireCommittee()
    const problem = checkSettings(settings)
    if (problem) return actionError(problem)

    const [{ data: reunion }, { count: ideaCount }] = await Promise.all([
      supabase.from('reunions').select('name, family_id').eq('id', reunionId).single(),
      supabase.from('reunion_ideas').select('id', { count: 'exact', head: true }).eq('reunion_id', reunionId),
    ])
    if (!reunion) return actionError('That reunion could not be found.')
    if (!ideaCount) return actionError('Add at least one idea before sending the list out.')

    await saveSettings(supabase, reunionId, settings)

    const label = closesLabel?.trim().slice(0, 80) || null
    const invite = votingInvite({ reunionName: reunion.name, ideaCount, closesLabel: label })
    const { data: opened, error: openError } = await supabase.rpc('open_idea_voting', {
      p_reunion: reunionId,
      p_title: invite.title,
      p_body: invite.body,
    })
    if (openError) throw new Error(openError.message)
    const row = (Array.isArray(opened) ? opened[0] : opened) as
      | { newly_opened: boolean; voters: IdeaVoters }
      | undefined
    if (!row?.newly_opened) {
      refresh(reunionId)
      return actionSuccess('Voting was already open. Nothing new was sent.')
    }
    voters = row.voters

    // Service client so every voter's address is readable whatever their
    // directory settings — but only this family's members, and only the
    // committee when only the committee votes.
    const service = createServiceClient()
    let query = service.from('members').select('email').eq('family_id', reunion.family_id)
    if (voters === 'committee') query = query.in('role', ['committee', 'treasurer', 'admin'])
    const [{ data: people }, { data: family }] = await Promise.all([
      query,
      service.from('families').select('slug').eq('id', reunion.family_id).single(),
    ])

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
    const result = await sendBulkEmail({
      recipients: ((people ?? []) as { email: string | null }[])
        .map((p) => p.email)
        .filter((e): e is string => Boolean(e)),
      subject: invite.title,
      html: votingEmailHtml(
        invite.title,
        invite.body,
        reunion.name,
        withFamilyParam(`${appUrl}/reunion/${reunionId}/ideas`, family?.slug)
      ),
    })
    delivered = result.delivered
    failed = result.failed
    recipients = result.recipients
    firstError = result.errors[0]
    notConfigured = result.notConfigured
  } catch (e) {
    return failedWith(e, 'The list could not be sent out.')
  }

  refresh(reunionId)
  revalidatePath(`/reunion/${reunionId}`)

  const notice = voters === 'everyone' ? ' and posted on the reunion page' : ''
  if (notConfigured) {
    return {
      status: 'warning',
      message: `Voting is open${notice}, but no email went out — email is not set up yet.`,
    }
  }
  if (failed > 0) {
    return {
      status: 'warning',
      message: `Voting is open${notice}. Emailed ${delivered} of ${recipients}; ${failed} could not be reached${firstError ? ` — ${firstError}` : ''}.`,
    }
  }
  return actionSuccess(
    `Voting is open${notice}. Emailed ${delivered} ${delivered === 1 ? 'person' : 'people'}.`
  )
}

/** Puts one idea on the finalized list, or takes it off. */
export async function setIdeaFinalized(
  ideaId: string,
  reunionId: string,
  finalized: boolean
): Promise<ActionState> {
  try {
    const { supabase } = await requireCommittee()
    const { data, error } = await supabase
      .from('reunion_ideas')
      .update({ finalized_at: finalized ? new Date().toISOString() : null })
      .eq('id', ideaId)
      .select('id')
    if (error) throw new Error(error.message)
    if (!data || data.length === 0) return actionError('That idea could not be found.')
  } catch (e) {
    return failedWith(e, 'The finalized list could not be changed.')
  }
  refresh(reunionId)
  return actionSuccess(finalized ? 'Added to the finalized list.' : 'Taken off the finalized list.')
}

/**
 * Moves every current winner onto the finalized list. The winners are worked
 * out here from the stored votes, not taken from the page, so a stale tab
 * cannot finalize the wrong ideas.
 */
export async function finalizeWinners(reunionId: string): Promise<ActionState> {
  let moved = 0
  try {
    const { supabase } = await requireCommittee()
    const [{ data: reunion }, { data: ideaRows }, { data: countRows }] = await Promise.all([
      supabase.from('reunions').select('ideas_winner_count').eq('id', reunionId).single(),
      supabase
        .from('reunion_ideas')
        .select(
          'id, title, description, category, price_level, location_name, url, promoted_sub_event_id, finalized_at, created_at'
        )
        .eq('reunion_id', reunionId),
      supabase.rpc('idea_vote_counts', { p_reunion: reunionId }),
    ])
    if (!reunion) return actionError('That reunion could not be found.')

    const votes = Object.fromEntries(
      ((countRows ?? []) as { idea_id: string; votes: number }[]).map((r) => [r.idea_id, Number(r.votes)])
    )
    const ranked = rankIdeas(
      (ideaRows ?? []) as Idea[],
      votes,
      (reunion.ideas_winner_count as number | null) ?? DEFAULT_WINNER_COUNT
    )
    const ids = winnersToFinalize(ranked).map((i) => i.id)
    if (ids.length === 0) return actionSuccess('Every winner is already on the finalized list.')

    const { data, error } = await supabase
      .from('reunion_ideas')
      .update({ finalized_at: new Date().toISOString() })
      .in('id', ids)
      .is('finalized_at', null)
      .select('id')
    if (error) throw new Error(error.message)
    moved = data?.length ?? 0
  } catch (e) {
    return failedWith(e, 'The winners could not be moved.')
  }
  refresh(reunionId)
  return actionSuccess(`Moved ${moved} ${moved === 1 ? 'winner' : 'winners'} to the finalized list.`)
}
