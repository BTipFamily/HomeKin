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
  const code = (inviteCode ?? '').trim().toUpperCase()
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

/**
 * A profile someone added ahead of time for this address, when exactly one open
 * family has one. Lets a pre-added relative sign in without their invite code:
 * an admin of that family already vouched for the address, and Supabase has
 * verified it.
 *
 * Several families with a profile for the same address is ambiguous, so it
 * returns nothing and the person needs an invite code to say which.
 */
export async function findOnlyClaimableMember(
  service: SupabaseClient,
  email: string
): Promise<(ClaimableMember & { familyId: string }) | null> {
  const normalized = normalizeEmail(email)
  if (!normalized) return null

  // ilike narrows the read in the database (it can only over-match: `_` and
  // `%` are wildcards there); the exact comparison below decides.
  const { data } = await service
    .from('members')
    .select('id, email, family_id')
    .eq('created_by_proxy', true)
    .is('auth_user_id', null)
    .ilike('email', normalized)
    .order('created_at', { ascending: true })

  const matches = ((data ?? []) as { id: string; email: string; family_id: string }[]).filter(
    (m) => normalizeEmail(m.email) === normalized
  )
  const families = new Set(matches.map((m) => m.family_id))
  if (families.size !== 1) return null

  const match = matches[0]
  if (!(await isFamilyOpen(service, match.family_id))) return null
  return { id: match.id, email: match.email, familyId: match.family_id }
}
