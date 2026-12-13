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

/**
 * Marks an invite code as redeemed.
 *
 * Runs for every successful signup, not only ones that created a profile:
 * someone who already had a member row used to leave their code redeemable
 * forever. The `used_at is null` guard keeps a second redemption from
 * overwriting the first.
 */
export async function redeemInviteCode(
  service: SupabaseClient,
  inviteCode: string | null | undefined,
  memberId: string,
  /** The family the member joined; a code from another family is left alone. */
  familyId?: string | null
): Promise<void> {
  const code = (inviteCode ?? '').trim().toUpperCase()
  if (!code) return

  let query = service
    .from('invite_codes')
    .update({ used_by: memberId, used_at: new Date().toISOString() })
    .eq('code', code)
  if (familyId) query = query.eq('family_id', familyId)
  await query.is('used_at', null)
}

/**
 * The family an invite code admits someone to, or null if the code is missing,
 * unknown, already used or expired.
 *
 * An invite code is the only way into a family other than being added by its
 * admin, so a spent code must not work twice: that would let anyone holding an
 * old link join a family they were never invited to.
 */
export async function inviteCodeFamily(
  service: SupabaseClient,
  inviteCode: string | null | undefined
): Promise<string | null> {
  const code = (inviteCode ?? '').trim().toUpperCase()
  if (!code) return null

  const { data } = await service
    .from('invite_codes')
    .select('family_id, used_at, expires_at')
    .eq('code', code)
    .maybeSingle()

  if (!data || data.used_at) return null
  if (data.expires_at && new Date(data.expires_at as string) < new Date()) return null
  return (data.family_id as string) ?? null
}

/**
 * The platform's only family, while there is just one. Keeps the original
 * single-family signup working (no code needed to land in it) until the
 * "start or join a family" signup replaces it.
 */
export async function soleFamily(service: SupabaseClient): Promise<string | null> {
  const { data } = await service.from('families').select('id').limit(2)
  return data && data.length === 1 ? (data[0].id as string) : null
}
