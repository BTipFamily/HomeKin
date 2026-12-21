'use server'

import { revalidatePath } from 'next/cache'
import { isCommitteeRole } from '@/lib/roles'
import { createClient } from '@/lib/supabase/server'
import { actionError, actionSuccess, failedWith, type ActionState } from '@/lib/action-state'
import { eventDates, reunionDays } from '@/lib/event-days'
import {
  agendaBrief,
  countAgeGroups,
  readChosen,
  readSuggestions,
  readTime,
  type AgendaSuggestion,
  type BriefEvent,
} from '@/lib/agenda-ai'
import {
  AgendaAiError,
  NOT_SET_UP,
  agendaAiMissingKey,
  requestAgendaDraft,
} from '@/lib/agenda-ai-request'

// Drafting the agenda with AI: ask for suggestions, then add the ones the
// committee ticked. Two separate steps on purpose. The first saves nothing, so
// nothing reaches the agenda that a person has not chosen.

export type DraftAgendaResult =
  | { status: 'error'; message: string }
  | {
      status: 'success'
      /** `priceLevel` is our own, for the review screen; it is never sent. */
      suggestions: (AgendaSuggestion & { priceLevel: number | null })[]
      unplaced: string[]
    }

type Db = Awaited<ReturnType<typeof createClient>>

/** The signed-in committee member and a reunion whose agenda is still a draft. */
async function openDraft(supabase: Db, reunionId: string) {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error('Please sign in again.')
  const { data: member } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member || !isCommitteeRole(member.role)) {
    throw new Error('Only the committee can draft the agenda.')
  }

  const { data: reunion } = await supabase
    .from('reunions')
    .select('start_date, end_date, location_name, agenda_published_at')
    .eq('id', reunionId)
    .single()
  if (!reunion) throw new Error('That reunion could not be found.')
  if (reunion.agenda_published_at) {
    throw new Error('The agenda is already shared with the family. Add events one at a time now.')
  }
  const days = reunionDays(reunion.start_date, reunion.end_date)
  if (days.length === 0) throw new Error('Set the reunion’s dates first.')
  return { memberId: member.id as string, location: reunion.location_name as string | null, days }
}

/** Finalized activities that are not on the agenda yet, oldest first. */
async function waitingActivities(supabase: Db, reunionId: string) {
  const { data, error } = await supabase
    .from('reunion_ideas')
    .select('id, title, description, location_name, price_level')
    .eq('reunion_id', reunionId)
    .not('finalized_at', 'is', null)
    .is('promoted_sub_event_id', null)
    .order('created_at')
  if (error) throw new Error('The finalized activities could not be read.')
  return (data ?? []) as {
    id: string
    title: string
    description: string | null
    location_name: string | null
    price_level: number
  }[]
}

async function agendaEvents(supabase: Db, reunionId: string): Promise<BriefEvent[]> {
  const { data, error } = await supabase
    .from('sub_events')
    .select('name, date, extra_dates, time, duration_minutes')
    .eq('reunion_id', reunionId)
    .order('date')
    .order('time')
  if (error) throw new Error('The agenda could not be read.')
  return (data ?? []).map((e) => ({
    name: e.name as string,
    dates: eventDates(e as { date: string; extra_dates: string[] | null }),
    time: e.time as string | null,
    durationMinutes: e.duration_minutes as number | null,
  }))
}

/** Asks Claude for a draft. Saves nothing but the count toward the daily limit. */
export async function draftAgenda(reunionId: string): Promise<DraftAgendaResult> {
  try {
    const supabase = await createClient()
    const { days, location } = await openDraft(supabase, reunionId)
    if (agendaAiMissingKey()) return { status: 'error', message: NOT_SET_UP }

    const [ideas, events, { data: people, error: peopleError }] = await Promise.all([
      waitingActivities(supabase, reunionId),
      agendaEvents(supabase, reunionId),
      // Birth dates only, and only to count them: no names are read here.
      supabase.from('members').select('date_of_birth'),
    ])
    if (peopleError) throw new Error('The family’s ages could not be counted.')
    const activities = ideas.map((i) => ({ id: i.id, name: i.title }))

    const { data: allowed, error: claimError } = await supabase.rpc('claim_agenda_ai_request', {
      p_reunion: reunionId,
    })
    if (claimError) throw new Error('The draft could not be started. Reload the page and try again.')
    if (!allowed) {
      return {
        status: 'error',
        message: 'Your family has used its 10 AI drafts for today. Try again tomorrow, or add events yourself.',
      }
    }

    const items = await requestAgendaDraft(
      agendaBrief({
        days,
        location,
        people: countAgeGroups(
          (people ?? []).map((p) => p.date_of_birth as string | null),
          days[0]
        ),
        events,
        activities,
      })
    )
    const { suggestions, unplaced } = readSuggestions(items, { days, activities, events })
    if (suggestions.length === 0) {
      throw new AgendaAiError('The draft had nothing that fits this reunion. Try again.')
    }
    const priceOf = new Map(ideas.map((i) => [i.id, i.price_level]))
    return {
      status: 'success',
      suggestions: suggestions.map((s) => ({
        ...s,
        priceLevel: s.ideaId ? (priceOf.get(s.ideaId) ?? null) : null,
      })),
      unplaced,
    }
  } catch (e) {
    return {
      status: 'error',
      message: e instanceof Error && e.message ? e.message : 'The draft could not be made.',
    }
  }
}

/**
 * Adds the ticked suggestions to the draft agenda as ordinary events.
 *
 * A finalized activity brings its own description and place, as it does through
 * the new-event form. One at a time, so a row that fails leaves the rest added
 * and the committee is told how many went in.
 */
export async function addSuggestions(reunionId: string, chosen: unknown): Promise<ActionState> {
  let added = 0
  const skipped: string[] = []
  const doubled: string[] = []
  try {
    const supabase = await createClient()
    const { memberId, days } = await openDraft(supabase, reunionId)
    const rows = readChosen(chosen, days)
    const [ideas, events] = await Promise.all([
      waitingActivities(supabase, reunionId),
      agendaEvents(supabase, reunionId),
    ])
    const ideaById = new Map(ideas.map((i) => [i.id, i]))

    for (const row of rows) {
      const idea = row.ideaId ? ideaById.get(row.ideaId) : null
      // Someone else on the committee added it, or took it off the list, since.
      const gone = row.ideaId !== null && !idea
      const repeated = events.some(
        (e) =>
          e.name.toLowerCase() === row.name.toLowerCase() &&
          e.dates.includes(row.date) &&
          readTime(e.time) === row.time
      )
      if (gone || repeated) {
        skipped.push(row.name)
        continue
      }

      const { data: event, error } = await supabase
        .from('sub_events')
        .insert({
          reunion_id: reunionId,
          name: row.name,
          description: idea?.description ?? null,
          location_name: idea?.location_name ?? null,
          date: row.date,
          time: row.time,
          duration_minutes: row.durationMinutes,
          cost_per_person: 0,
          created_by: memberId,
        })
        .select('id')
        .single()
      if (error || !event) {
        skipped.push(row.name)
        continue
      }

      if (idea) {
        const { data: linked } = await supabase
          .from('reunion_ideas')
          .update({ promoted_sub_event_id: event.id })
          .eq('id', idea.id)
          .eq('reunion_id', reunionId)
          .is('promoted_sub_event_id', null)
          .select('id')
        // Added by someone else in the meantime: take ours back out, so the
        // activity is not on the agenda twice.
        if (!linked?.length) {
          const { error: undoError } = await supabase.from('sub_events').delete().eq('id', event.id)
          ;(undoError ? doubled : skipped).push(row.name)
          continue
        }
      }
      added++
    }
  } catch (e) {
    return failedWith(e, 'The suggestions could not be added.')
  }

  revalidatePath(`/reunion/${reunionId}`, 'layout')

  const quoted = (list: string[]) => list.map((n) => `“${n}”`).join(', ')
  if (doubled.length > 0) {
    return {
      status: 'warning',
      message: `Added ${added}. ${quoted(doubled)} may now be on the agenda twice; delete one.`,
    }
  }
  const names = quoted(skipped)
  if (added === 0) {
    return actionError(`Nothing was added. Already on the agenda, or not saved: ${names}.`)
  }
  const done = `Added ${added} ${added === 1 ? 'event' : 'events'} to the draft. Open each one to set its price, place and details before you share.`
  return skipped.length > 0
    ? { status: 'warning', message: `${done} Not added: ${names}.` }
    : actionSuccess(done)
}
