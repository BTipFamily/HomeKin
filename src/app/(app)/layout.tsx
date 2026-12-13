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

  // A family still being set up opens only through the onboarding steps, and
  // only for its organizer; a suspended one not at all. Members of either are
  // shown the picker, which says why.
  if (family.status === 'setup') {
    redirect(family.role === 'admin' ? '/onboarding' : '/families')
  }
  if (family.status === 'suspended') redirect('/families')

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
      {family.status === 'pending_approval' && (
        <div className="border-b border-warning-border bg-warning-surface px-4 py-2 text-center text-sm text-warning-foreground">
          {family.name} is waiting for approval. You can set everything up now; invite links start
          working once HomeKin approves it.
        </div>
      )}
      <main className="flex-1">{children}</main>
      <Toaster />
    </div>
  )
}
