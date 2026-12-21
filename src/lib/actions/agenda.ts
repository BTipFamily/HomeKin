'use server'

import { revalidatePath } from 'next/cache'
import { isCommitteeRole } from '@/lib/roles'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { sendBulkEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/email-layout'
import { withFamilyParam } from '@/lib/family'
import { actionError, actionSuccess, failedWith, type ActionState } from '@/lib/action-state'
import { agendaInvite } from '@/lib/agenda'
import { eventDates } from '@/lib/event-days'

// Sharing the agenda (047). Until then a reunion's events are the committee's
// draft: the database hides them from everyone else and refuses signups. This
// returns an ActionState rather than throwing, as a thrown Server Action loses
// its message in production (see action-state.ts).

function agendaEmailHtml(title: string, body: string, reunionName: string, url: string): string {
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111;">
      <p style="font-size:13px;color:#666;margin:0 0 4px;">${escapeHtml(reunionName)}</p>
      <h1 style="font-size:20px;margin:0 0 16px;">${escapeHtml(title)}</h1>
      <p style="font-size:15px;line-height:1.6;margin:0 0 14px;">${escapeHtml(body)}</p>
      <p style="margin:24px 0 0;">
        <a href="${url}" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block;font-size:14px;">
          See the agenda
        </a>
      </p>
    </div>
  `
}

/**
 * Shares the agenda with the family: shows them the events, posts a pinned
 * notice on the reunion page and emails every member.
 *
 * The database stamps the share once (publish_agenda) and the email goes only
 * when this call was the one that did, so a double press does not email the
 * family twice. There is no taking it back: by then families may have signed
 * up. Events added afterwards appear straight away, as they always have.
 */
export async function shareAgenda(reunionId: string): Promise<ActionState> {
  let delivered = 0
  let failed = 0
  let recipients = 0
  let firstError: string | undefined
  let notConfigured = false
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return actionError('Please sign in again.')
    const { data: member } = await supabase
      .from('members')
      .select('role')
      .eq('auth_user_id', user.id)
      .single()
    if (!member || !isCommitteeRole(member.role)) {
      return actionError('Only the committee can share the agenda.')
    }

    const [{ data: reunion }, { data: events }] = await Promise.all([
      supabase.from('reunions').select('name, family_id').eq('id', reunionId).single(),
      supabase.from('sub_events').select('date, extra_dates').eq('reunion_id', reunionId),
    ])
    if (!reunion) return actionError('That reunion could not be found.')
    const rows = (events ?? []) as { date: string; extra_dates: string[] | null }[]
    if (rows.length === 0) return actionError('Add at least one event before sharing the agenda.')

    const dayCount = new Set(rows.flatMap((e) => eventDates(e))).size
    const invite = agendaInvite({ reunionName: reunion.name, eventCount: rows.length, dayCount })

    const { data: published, error } = await supabase.rpc('publish_agenda', {
      p_reunion: reunionId,
      p_title: invite.title,
      p_body: invite.body,
    })
    if (error) throw new Error(error.message)
    const row = (Array.isArray(published) ? published[0] : published) as
      | { newly_published: boolean }
      | undefined
    if (!row?.newly_published) {
      revalidatePath(`/reunion/${reunionId}/agenda`)
      return actionSuccess('The agenda was already shared. Nothing new was sent.')
    }

    // Service client so every member's address is readable whatever their
    // directory settings, but only this family's.
    const service = createServiceClient()
    const [{ data: people }, { data: family }] = await Promise.all([
      service.from('members').select('email').eq('family_id', reunion.family_id),
      service.from('families').select('slug').eq('id', reunion.family_id).single(),
    ])
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
    const result = await sendBulkEmail({
      recipients: ((people ?? []) as { email: string | null }[])
        .map((p) => p.email)
        .filter((e): e is string => Boolean(e)),
      subject: invite.title,
      html: agendaEmailHtml(
        invite.title,
        invite.body,
        reunion.name,
        withFamilyParam(`${appUrl}/reunion/${reunionId}/agenda`, family?.slug)
      ),
    })
    delivered = result.delivered
    failed = result.failed
    recipients = result.recipients
    firstError = result.errors[0]
    notConfigured = result.notConfigured
  } catch (e) {
    return failedWith(e, 'The agenda could not be shared.')
  }

  revalidatePath(`/reunion/${reunionId}`, 'layout')

  if (notConfigured) {
    return {
      status: 'warning',
      message:
        'The agenda is shared and posted on the reunion page, but no email went out — email is not set up yet.',
    }
  }
  if (failed > 0) {
    return {
      status: 'warning',
      message: `The agenda is shared and posted on the reunion page. Emailed ${delivered} of ${recipients}; ${failed} could not be reached${firstError ? ` — ${firstError}` : ''}.`,
    }
  }
  return actionSuccess(
    `The agenda is shared and posted on the reunion page. Emailed ${delivered} ${delivered === 1 ? 'person' : 'people'}.`
  )
}
