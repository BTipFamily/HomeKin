// Switches for features that depend on setup outside this codebase.

/**
 * "Use my Facebook photo" on your own profile.
 *
 * Off until a Meta app with Facebook Login is live, the Facebook provider is
 * configured in Supabase, and manual identity linking is on — with any of those
 * missing the button would send people to an error. See the README.
 *
 * NEXT_PUBLIC_ because the button is rendered from it; like every public
 * variable it is fixed at build time, so changing it needs a redeploy.
 */
export function facebookPhotoEnabled(): boolean {
  return process.env.NEXT_PUBLIC_FACEBOOK_PHOTO_ENABLED === 'true'
}

/**
 * "Start a new family" at signup, and the onboarding steps behind it.
 *
 * Off until Stripe Connect lets each family take card payments into its own
 * account (phase 5): until then a new family's card payments would land in the
 * platform's Stripe account. Relatives joining with an invite code are not
 * affected either way.
 *
 * NEXT_PUBLIC_ because the signup page renders the link from it, so changing it
 * needs a redeploy.
 */
export function startFamilyEnabled(): boolean {
  return process.env.NEXT_PUBLIC_START_FAMILY_ENABLED === 'true'
}

/**
 * Whether a family that finishes onboarding waits for a platform admin before
 * relatives can join. On unless explicitly switched off: the safe default for
 * the first weeks, and a kill switch afterwards.
 */
export function familyRequiresApproval(): boolean {
  return process.env.FAMILY_REQUIRES_APPROVAL !== 'false'
}
