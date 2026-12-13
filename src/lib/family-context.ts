// Server-side answers to "which family is this request for, and who am I in it".

import { cache } from 'react'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { FAMILY_COOKIE, resolveActiveFamily, type MyFamily } from '@/lib/family'

/** Every family the signed-in login belongs to. Empty when signed out. */
export const getMyFamilies = cache(async (): Promise<MyFamily[]> => {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('my_families')
  if (error || !data) return []
  return data as MyFamily[]
})

/** The family on screen for this request, or null if the person must choose. */
export const getActiveFamily = cache(async (): Promise<MyFamily | null> => {
  const cookieStore = await cookies()
  const families = await getMyFamilies()
  return resolveActiveFamily(families, cookieStore.get(FAMILY_COOKIE)?.value)
})

export type FamilyMember = {
  userId: string
  familyId: string
  family: MyFamily
  memberId: string
  role: MyFamily['role']
}

async function currentFamilyMember(): Promise<FamilyMember | 'signed-out' | 'no-family'> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return 'signed-out'
  const family = await getActiveFamily()
  if (!family) return 'no-family'
  return {
    userId: user.id,
    familyId: family.family_id,
    family,
    memberId: family.member_id,
    role: family.role,
  }
}

/**
 * The signed-in user in the active family, or a redirect: to /login when signed
 * out, to /families when there is no family to act in.
 *
 * Every server action and route that uses the service client must start here
 * (or with getFamilyMember) and filter its queries on the familyId returned.
 */
export async function requireFamilyMember(): Promise<FamilyMember> {
  const result = await currentFamilyMember()
  if (result === 'signed-out') redirect('/login')
  if (result === 'no-family') redirect('/families')
  return result
}

/** Like requireFamilyMember, for code that must answer rather than redirect. */
export async function getFamilyMember(): Promise<FamilyMember | null> {
  const result = await currentFamilyMember()
  return typeof result === 'string' ? null : result
}
