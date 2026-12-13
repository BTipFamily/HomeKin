import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { provisionMember } from '@/lib/auth-provision'
import { FAMILY_COOKIE, familyCookieOptions } from '@/lib/family'

/**
 * The immediate-session path: used when signup returns a session without an
 * email round-trip, so neither confirmation route ever runs.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  const { name, phone, family_branch, invite_code } = await request.json()

  const cookieStore = await cookies()
  const provisioned = await provisionMember(
    createServiceClient(),
    user,
    invite_code,
    { name, phone, family_branch },
    { activeFamilyId: cookieStore.get(FAMILY_COOKIE)?.value }
  )

  if (!provisioned) {
    return NextResponse.json({ error: 'Could not create your profile' }, { status: 500 })
  }
  // Land in a family just joined by invite; otherwise the proxy decides.
  if (provisioned.joinedByInvite) {
    cookieStore.set(FAMILY_COOKIE, provisioned.familyId, familyCookieOptions)
  }

  return NextResponse.json({ ok: true })
}
