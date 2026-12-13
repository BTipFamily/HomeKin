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
    <main className="flex min-h-screen flex-col items-center px-4 py-12">
      <div className="mb-8 flex flex-col items-center text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/homekin-mark.svg" alt="" width={48} height={48} className="h-12 w-12 rounded-2xl shadow-lift" />
        <p className="mt-3 font-serif text-2xl font-bold tracking-tight">HomeKin</p>
        <p className="mt-0.5 text-sm text-muted-foreground">Setting up your family</p>
      </div>
      <div className="w-full max-w-lg animate-rise">{children}</div>
    </main>
  )
}
