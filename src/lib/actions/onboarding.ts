'use server'

import { cookies } from 'next/headers'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { FAMILY_COOKIE, familyCookieOptions, slugifyFamilyName } from '@/lib/family'
import { familyRequiresApproval, startFamilyEnabled } from '@/lib/feature-flags'
import { normalizeEmail } from '@/lib/member-linking'
import { cleanFamilyName, getSetupFamily, slugCandidates } from '@/lib/onboarding'

/**
 * `done` carries where to go next. The page goes there with a full load rather
 * than a server-action redirect: the browser Supabase client is made once per
 * page load and keeps the family header it started with, so switching families
 * in place would leave it querying the old one (see families/select).
 */
export type OnboardingState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'done'; next: string }

/**
 * Creates the organizer's family and their admin profile in it, makes it the
 * active family, and moves on to the payments step.
 *
 * The service role writes both rows: families has no insert policy (its Stripe
 * columns must never be writable from a browser), and the profile is the first
 * member of a family nobody belongs to yet, which no RLS policy could allow.
 * The family_id of every write is the one just created, never one from input.
 *
 * Submitting twice resumes the family from the first submit rather than making
 * a second: a login has at most one family in setup.
 */
export async function createFamily(
  _prev: OnboardingState,
  formData: FormData
): Promise<OnboardingState> {
  if (!startFamilyEnabled()) {
    return { status: 'error', message: 'Starting a new family is not open yet.' }
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { status: 'error', message: 'You are not signed in.' }

  const existing = await getSetupFamily()
  if (existing) return activate(existing.family_id, '/onboarding/payments')

  const name = cleanFamilyName(formData.get('family_name') as string | null)
  const yourName = ((formData.get('your_name') as string | null) ?? '').trim().slice(0, 120)
  const branch = ((formData.get('family_branch') as string | null) ?? '').trim().slice(0, 120)
  const email = normalizeEmail(user.email)

  if (!name) return { status: 'error', message: 'Give your family a name.' }
  if (!yourName) return { status: 'error', message: 'Enter your name.' }
  if (!email) return { status: 'error', message: 'Your account has no email address.' }

  const base = slugifyFamilyName(name) || 'family'
  const service = createServiceClient()

  let familyId: string | null = null
  for (const slug of slugCandidates(base)) {
    const { data, error } = await service
      .from('families')
      .insert({ name, slug, status: 'setup', created_by: user.id })
      .select('id')
      .single()
    if (!error && data) {
      familyId = data.id as string
      break
    }
    if (error?.code !== '23505') {
      return { status: 'error', message: `Could not create your family: ${error?.message}` }
    }
    // A clash on the one-family-in-setup index means a parallel submit got
    // there first. Looked up directly: getSetupFamily is cached for this
    // request and would still say there is none.
    if (error.message.includes('families_one_setup_per_creator')) {
      const { data: raced } = await service
        .from('families')
        .select('id')
        .eq('created_by', user.id)
        .eq('status', 'setup')
        .maybeSingle()
      if (raced) return activate(raced.id as string, '/onboarding/payments')
      return { status: 'error', message: 'You are already setting up a family. Reload the page.' }
    }
  }
  if (!familyId) {
    return { status: 'error', message: 'That family name is taken many times over. Try another.' }
  }

  const { error: memberError } = await service.from('members').insert({
    family_id: familyId,
    auth_user_id: user.id,
    name: yourName,
    email,
    family_branch: branch || null,
    role: 'admin',
    created_by_proxy: false,
  })

  if (memberError) {
    // Leave nothing half-made: a family with no admin could never be finished.
    await service.from('families').delete().eq('id', familyId).eq('status', 'setup')
    return { status: 'error', message: `Could not create your profile: ${memberError.message}` }
  }

  return activate(familyId, '/onboarding/payments')
}

/**
 * Finishes onboarding. The family opens straight away, or waits for a platform
 * admin when approval is required (the default); either way the organizer can
 * use it from now on.
 */
export async function finishOnboarding(): Promise<OnboardingState> {
  const family = await getSetupFamily()
  if (!family) return { status: 'done', next: '/dashboard' }

  const service = createServiceClient()
  const { error } = await service
    .from('families')
    .update({ status: familyRequiresApproval() ? 'pending_approval' : 'active' })
    .eq('id', family.family_id)
    .eq('status', 'setup')
  if (error) {
    return { status: 'error', message: `Could not finish setting up your family: ${error.message}` }
  }

  return activate(family.family_id, '/dashboard')
}

/** Makes `familyId` the active family; the page then loads `next`. */
async function activate(familyId: string, next: string): Promise<OnboardingState> {
  ;(await cookies()).set(FAMILY_COOKIE, familyId, familyCookieOptions)
  return { status: 'done', next }
}
