// Turning a freshly verified auth user into a member of the directory.
//
// Three entry points reach this now — the OAuth/magic-link callback, the
// confirmation link we email ourselves, and the immediate-session path after
// signup. They have to agree, or the same person ends up with two profiles.

import type { SupabaseClient, User } from '@supabase/supabase-js'
import {
  claimInviteCode,
  findClaimableMember,
  findOnlyClaimableMember,
  finishInviteClaim,
  normalizeEmail,
  releaseInviteClaim,
} from '@/lib/member-linking'

export type Provisioned = {
  memberId: string
  familyId: string
  /** True when a valid invite code chose the family, i.e. they just joined it. */
  joinedByInvite: boolean
}

/**
 * Links `user` to a member row in the right family, creating one if nothing is
 * waiting for them, and redeems the invite code either way.
 *
 * The code is claimed before anything is created (see claimInviteCode), so two
 * signups racing on one link cannot both join; a claim that produces no member
 * is released.
 *
 * The family is, in order: the one the invite code belongs to; the one the
 * caller says is active, if the login is already in it; the login's only (or
 * first) family; the one family that pre-added a profile for this address.
 * With none of those this returns null without creating anything: a login with
 * no code and no family is either an organizer about to start a family or a
 * relative who needs an invite, and neither should land in someone else's
 * family. (Before families existed this fell back to the platform's only
 * family, which would have dropped every new organizer into the original one.)
 *
 * A login can belong to several families, so every lookup here is scoped to the
 * chosen family: the service role bypasses RLS, and an unscoped lookup would
 * claim, or duplicate, a profile in the wrong family.
 */
export async function provisionMember(
  service: SupabaseClient,
  user: User,
  inviteCode: string | null | undefined,
  profile?: { name?: string | null; phone?: string | null; family_branch?: string | null },
  options?: { activeFamilyId?: string | null }
): Promise<Provisioned | null> {
  const email = normalizeEmail(user.email)

  const { data: membershipRows } = await service
    .from('members')
    .select('id, family_id')
    .eq('auth_user_id', user.id)
    .order('created_at', { ascending: true })
  const memberships = (membershipRows ?? []) as { id: string; family_id: string }[]

  const claim = await claimInviteCode(service, inviteCode)
  const invitedTo = claim?.familyId ?? null
  // Only for an address Supabase has confirmed: the claim rests on the email
  // alone, so an unverified one must never reach a pre-added profile.
  const preAdded =
    !invitedTo && memberships.length === 0 && user.email_confirmed_at
      ? await findOnlyClaimableMember(service, email)
      : null
  const familyId =
    invitedTo ??
    memberships.find((m) => m.family_id === options?.activeFamilyId)?.family_id ??
    memberships[0]?.family_id ??
    preAdded?.familyId ??
    null

  if (!familyId) return null

  let memberId: string | null = memberships.find((m) => m.family_id === familyId)?.id ?? null

  if (!memberId) {
    // Claim the directory profile added for this person ahead of time, matching
    // on email without regard to case — Supabase Auth lowercases addresses,
    // profiles added by hand keep whatever case they were given.
    const proxyMember = preAdded ?? (await findClaimableMember(service, email, familyId))

    if (proxyMember) {
      await service
        .from('members')
        .update({ auth_user_id: user.id, created_by_proxy: false, email })
        .eq('id', proxyMember.id)
        .eq('family_id', familyId)
      memberId = proxyMember.id
    } else {
      const meta = (user.user_metadata || {}) as Record<string, string | undefined>
      const { data: created } = await service
        .from('members')
        .insert({
          family_id: familyId,
          auth_user_id: user.id,
          name: profile?.name || meta.name || email.split('@')[0],
          email,
          phone: profile?.phone || meta.phone || null,
          family_branch: profile?.family_branch || meta.family_branch || null,
          role: 'member',
        })
        .select('id')
        .single()
      memberId = created?.id ?? null
    }
  }

  // Redeem the code whether or not a profile was just created: someone who
  // already had a member row used to leave their code redeemable forever.
  if (claim) {
    if (memberId) await finishInviteClaim(service, claim, memberId)
    else await releaseInviteClaim(service, claim)
  }

  return memberId ? { memberId, familyId, joinedByInvite: invitedTo === familyId } : null
}
