import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { createClient } from '@/lib/supabase/server'
import { getActiveFamily, getMyFamilies } from '@/lib/family-context'
import { FAMILY_COOKIE } from '@/lib/family'
import { AppNav } from '@/components/layout/app-nav'
import { PresenceHeartbeat } from '@/components/presence-heartbeat'
import { Toaster } from '@/components/ui/toaster'

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) redirect('/login')

  const [families, family] = await Promise.all([getMyFamilies(), getActiveFamily()])

  // No family at all (a deleted profile, or joining never finished), or several
  // and none chosen: the picker explains either case.
  if (!family) redirect('/families')

  // The cookie is what the database scopes by. If it names some other family
  // (stale, or left over from a family this login has since left), queries
  // would come back empty — put it right before rendering anything.
  const cookieFamily = (await cookies()).get(FAMILY_COOKIE)?.value
  if (cookieFamily !== family.family_id) {
    redirect(`/families/select?id=${family.family_id}`)
  }

  // The member record for this login in the active family.
  const { data: member } = await supabase
    .from('members')
    .select('*')
    .eq('id', family.member_id)
    .single()

  if (!member) {
    redirect('/families')
  }

  // Load all reunions for the nav switcher
  const { data: reunions } = await supabase
    .from('reunions')
    .select('*')
    .order('year', { ascending: false })

  return (
    <div className="flex min-h-screen flex-col">
      {/* Keeps last_seen_at fresh so the chat roster knows who is around. */}
      <PresenceHeartbeat />
      <AppNav member={member} reunions={reunions ?? []} families={families} activeFamily={family} />
      <main className="flex-1">{children}</main>
      <Toaster />
    </div>
  )
}
