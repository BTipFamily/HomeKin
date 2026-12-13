import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { startFamilyEnabled } from '@/lib/feature-flags'

/**
 * Starting a family. Outside the (app) group on purpose: that layout needs an
 * active family, and a new organizer has none until the first step is done.
 */
export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login?next=/onboarding')
  if (!startFamilyEnabled()) redirect('/families')

  return (
    <main className="flex min-h-screen flex-col items-center bg-muted/30 px-4 py-12">
      <div className="mb-8 text-center">
        <p className="text-2xl font-bold text-primary">HomeKin</p>
        <p className="mt-1 text-sm text-muted-foreground">Setting up your family</p>
      </div>
      <div className="w-full max-w-lg">{children}</div>
    </main>
  )
}
