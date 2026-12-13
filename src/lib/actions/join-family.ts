'use server'

import { cookies } from 'next/headers'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { provisionMember } from '@/lib/auth-provision'
import {
  familyOfCodeIfMember,
  inviteCodeStatus,
  normalizeInviteCode,
  type InviteCodeProblem,
} from '@/lib/member-linking'
import { FAMILY_COOKIE, familyCookieOptions } from '@/lib/family'

/**
 * `done` carries where to go next; the form goes there with a full page load,
 * because the browser Supabase client keeps the family header it started with.
 */
export type JoinFamilyState =
  | { status: 'idle' }
  | { status: 'error'; message: string; code?: string }
  | { status: 'done'; next: string }

const PROBLEMS: Record<InviteCodeProblem, string> = {
  invalid: "That code doesn't match any invite. Check it and try again.",
  used: 'That code has already been used. Ask your relative for a new one.',
  expired: 'That code has expired. Ask your relative for a new one.',
  not_open: "That family isn't open on HomeKin yet. Try again once it is.",
}

/**
 * Joins the signed-in login to the family an invite code belongs to, and makes
 * that family the active one. For people who already have a HomeKin login:
 * someone married into a second family, or someone whose login is in no
 * family yet.
 *
 * The code goes through provisionMember, like every signup: it is claimed
 * atomically, a profile the family pre-added for this address is linked rather
 * than duplicated, and a claim that makes no member is given back. A login
 * already in the code's family is just switched to it, leaving the code unused
 * for someone else.
 */
export async function joinFamilyWithCode(
  _prev: JoinFamilyState,
  formData: FormData
): Promise<JoinFamilyState> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { status: 'error', message: 'You are not signed in.' }

  const code = normalizeInviteCode(formData.get('code') as string | null)
  if (!code) return { status: 'error', message: 'Enter the invite code.' }

  const service = createServiceClient()

  const alreadyIn = await familyOfCodeIfMember(service, user.id, code)
  if (alreadyIn) return activate(alreadyIn)

  // Errors hand the code back: React resets the form after an action, and
  // someone fixing a typo shouldn't have to type the whole thing again.
  const status = await inviteCodeStatus(service, code)
  if (status !== 'valid') return { status: 'error', message: PROBLEMS[status], code }

  // Start the new profile from the one they already have elsewhere: their name
  // and phone are theirs in every family. Branch is not — it differs by family.
  const { data: existing } = await service
    .from('members')
    .select('name, phone')
    .eq('auth_user_id', user.id)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  const provisioned = await provisionMember(service, user, code, {
    name: (existing?.name as string | null) ?? null,
    phone: (existing?.phone as string | null) ?? null,
  })

  if (!provisioned?.joinedByInvite) {
    return {
      status: 'error',
      message: 'That code could not be used. It may have just been used by someone else.',
      code,
    }
  }

  return activate(provisioned.familyId)
}

async function activate(familyId: string): Promise<JoinFamilyState> {
  ;(await cookies()).set(FAMILY_COOKIE, familyId, familyCookieOptions)
  return { status: 'done', next: '/dashboard' }
}
