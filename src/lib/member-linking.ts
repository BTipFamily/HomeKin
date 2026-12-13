// Linking a newly signed-up auth user to the directory profile that was
// already waiting for them.
//
// Shared by the two places a signup can land — the email-confirmation callback
// and the immediate-session path — because a rule that only holds in one of
// them is how the same person ends up with two profiles.

import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The one true spelling of an email address in this app.
 *
 * Supabase Auth lowercases addresses when it creates an account, but a profile
 * typed in by an admin or pasted from a spreadsheet keeps whatever case it was
 * given. Comparing the two directly means `Joe@Gmail.com` never matches
 * `joe@gmail.com`, so the signup creates a duplicate instead of claiming the
 * existing profile.
 */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase()
}

export type ClaimableMember = { id: string; email: string }

/**
 * Finds an unclaimed profile whose email matches, ignoring case.
 *
 * Migration 012 lowercases stored addresses, so the fast path is an exact
 * match on the normalized value. The fallback scan covers rows that migration
 * had to skip — addresses held by more than one profile, which are duplicates
 * awaiting a merge. Picking the oldest of those is stable and predictable.
 */
export async function findClaimableMember(
  service: SupabaseClient,
  email: string,
  /** Only claim inside this family. Omitted only by single-family callers. */
  familyId?: string | null
): Promise<ClaimableMember | null> {
  const normalized = normalizeEmail(email)
  if (!normalized) return null

  // Service role bypasses RLS, so the family filter here is the only thing
  // stopping a signup in one family from claiming a profile in another.
  let exactQuery = service
    .from('members')
    .select('id, email')
    .eq('email', normalized)
    .eq('created_by_proxy', true)
  if (familyId) exactQuery = exactQuery.eq('family_id', familyId)
  const { data: exact } = await exactQuery
    .is('auth_user_id', null)
    .order('created_at', { ascending: true })
    .limit(1)

  if (exact && exact.length > 0) return exact[0] as ClaimableMember

  // `ilike` is not usable here: `_` is a wildcard in a LIKE pattern and a legal
  // character in an email local part, so `joe_smith@x.com` would match
  // addresses it should not. Compare in JS instead.
  let unclaimedQuery = service.from('members').select('id, email').eq('created_by_proxy', true)
  if (familyId) unclaimedQuery = unclaimedQuery.eq('family_id', familyId)
  const { data: unclaimed } = await unclaimedQuery
    .is('auth_user_id', null)
    .order('created_at', { ascending: true })

  const match = (unclaimed ?? []).find(
    (m) => normalizeEmail((m as ClaimableMember).email) === normalized
  )
  return (match as ClaimableMember) ?? null
}

/** Why an invite code can't be used. */
export type InviteCodeProblem = 'invalid' | 'used' | 'expired' | 'not_open'

/** The upper-cased, trimmed form codes are stored in. */
export function normalizeInviteCode(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase()
}

/**
 * Whether a code could be used right now, without using it. For messages only:
 * claimInviteCode decides for real, since a code can go between the two calls.
 */
export async function inviteCodeStatus(
  service: SupabaseClient,
  inviteCode: string
): Promise<'valid' | InviteCodeProblem> {
  const code = normalizeInviteCode(inviteCode)
  if (!code) return 'invalid'
  const { data, error } = await service
    .from('invite_codes')
    .select('used_at, expires_at, family_id')
    .eq('code', code)
    .maybeSingle()

  if (error || !data) return 'invalid'
  if (data.used_at) return 'used'
  if (data.expires_at && new Date(data.expires_at as string) < new Date()) return 'expired'
  if (!(await isFamilyOpen(service, data.family_id as string))) return 'not_open'
  return 'valid'
}

/**
 * The family an invite code belongs to, if this login is already a member of
 * it; otherwise null. Lets an old invite link, or a code for a family someone
 * is already in, switch to that family instead of spending the code. Says
 * nothing about codes of other families.
 */
export async function familyOfCodeIfMember(
  service: SupabaseClient,
  authUserId: string,
  inviteCode: string | null | undefined
): Promise<string | null> {
  const code = normalizeInviteCode(inviteCode)
  if (!code) return null
  const { data: invite } = await service
    .from('invite_codes')
    .select('family_id')
    .eq('code', code)
    .maybeSingle()
  if (!invite?.family_id) return null
  const { data: member } = await service
    .from('members')
    .select('id')
    .eq('family_id', invite.family_id)
    .eq('auth_user_id', authUserId)
    .maybeSingle()
  return member ? (invite.family_id as string) : null
}

/** An invite code this signup holds: claimed, but not yet tied to a member. */
export type InviteClaim = { code: string; familyId: string; claimedAt: string }

/**
 * Takes an invite code for this signup, or returns null if the code is missing,
 * unknown, already used or expired.
 *
 * An invite code is the only way into a family other than being added by its
 * admin, so it must admit exactly one person. Reading "unused" and marking it
 * used later would let two signups racing on the same link both get in, so the
 * claim is one conditional update: whichever request sets `used_at` first gets
 * the row back, and the other gets nothing. `used_by` is filled in by
 * finishInviteClaim once the member exists, or the claim is released.
 */
export async function claimInviteCode(
  service: SupabaseClient,
  inviteCode: string | null | undefined
): Promise<InviteClaim | null> {
  const code = normalizeInviteCode(inviteCode)
  if (!code) return null

  const { data: current } = await service
    .from('invite_codes')
    .select('family_id, used_at, expires_at')
    .eq('code', code)
    .maybeSingle()
  if (!current || current.used_at) return null
  if (current.expires_at && new Date(current.expires_at as string) < new Date()) return null
  // A family still being set up (or waiting for approval, or suspended) admits
  // nobody yet. Checked before claiming, so the code stays usable for later.
  if (!(await isFamilyOpen(service, current.family_id as string))) return null

  const claimedAt = new Date().toISOString()
  const { data: claimed } = await service
    .from('invite_codes')
    .update({ used_at: claimedAt })
    .eq('code', code)
    .is('used_at', null)
    .select('family_id')
    .maybeSingle()

  if (!claimed?.family_id) return null
  return { code, familyId: claimed.family_id as string, claimedAt }
}

/** Records who used a claimed code. */
export async function finishInviteClaim(
  service: SupabaseClient,
  claim: InviteClaim,
  memberId: string
): Promise<void> {
  await service
    .from('invite_codes')
    .update({ used_by: memberId })
    .eq('code', claim.code)
    .eq('used_at', claim.claimedAt)
}

/** Gives a claimed code back when no member came of it, so the link still works. */
export async function releaseInviteClaim(
  service: SupabaseClient,
  claim: InviteClaim
): Promise<void> {
  await service
    .from('invite_codes')
    .update({ used_at: null })
    .eq('code', claim.code)
    .eq('used_at', claim.claimedAt)
    .is('used_by', null)
}

/** Whether a family is open to new members: only `active` ones are. */
export async function isFamilyOpen(service: SupabaseClient, familyId: string): Promise<boolean> {
  const { data } = await service.from('families').select('status').eq('id', familyId).maybeSingle()
  return data?.status === 'active'
}

