// Where an organizer is in starting their family.

import { getMyFamilies } from '@/lib/family-context'
import type { MyFamily } from '@/lib/family'

/**
 * The family this login is still setting up, if any: one in `setup` that they
 * are an admin of. A login has at most one (a partial unique index on
 * families.created_by enforces it), so resuming never has to choose.
 */
export async function getSetupFamily(): Promise<MyFamily | null> {
  const families = await getMyFamilies()
  return families.find((f) => f.status === 'setup' && f.role === 'admin') ?? null
}

export const ONBOARDING_STEPS = [
  { key: 'family', label: 'Your family', href: '/onboarding' },
  { key: 'payments', label: 'Payments', href: '/onboarding/payments' },
  { key: 'invite', label: 'Invite', href: '/onboarding/invite' },
  { key: 'finish', label: 'Go live', href: '/onboarding/finish' },
] as const

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]['key']

/** A family name as stored: trimmed, inner whitespace collapsed, at most 80 characters. */
export function cleanFamilyName(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
}

/** Candidate web names for a family, most wanted first: base, base-2, base-3… */
export function slugCandidates(base: string, count = 20): string[] {
  if (!base) return []
  return [base, ...Array.from({ length: count - 1 }, (_, i) => `${base}-${i + 2}`)]
}
