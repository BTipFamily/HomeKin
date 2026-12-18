import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Users, ChevronRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getMyFamilies } from '@/lib/family-context'
import { startFamilyEnabled } from '@/lib/feature-flags'
import type { FamilyStatus } from '@/lib/family'
import { SignOutButton } from './sign-out-button'
import { JoinFamilyForm } from '@/app/join/join-family-form'
import { ROLE_LABELS } from '@/lib/roles'
import type { Role } from '@/types/database'

/**
 * Which family? Shown when a login belongs to several families and has not
 * picked one, or belongs to none yet.
 *
 * Outside the (app) group on purpose: that layout needs an active family, and
 * sends people here when there isn't one.
 */
export default async function FamiliesPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login?next=/families')

  const families = await getMyFamilies()

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="w-full max-w-md animate-rise">
        <div className="mb-6 text-center">
          <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Users className="h-7 w-7" />
          </span>
          <h1 className="text-2xl font-bold">
            {families.length > 0 ? 'Which family?' : "You're not in a family yet"}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {families.length > 0
              ? 'You belong to more than one family on HomeKin. Pick one — you can switch any time from the menu at the top.'
              : 'Open the invite link a relative sent you, or enter its code below.'}
          </p>
        </div>

        {families.length > 0 && (
          <ul className="space-y-2">
            {families.map((f) => (
              <li key={f.family_id}>
                <Link
                  href={`/families/select?id=${f.family_id}`}
                  className="flex items-center gap-4 rounded-2xl border border-border/70 bg-card p-4 shadow-card card-hover"
                >
                  <span
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-hero font-serif text-xl font-bold text-white"
                    aria-hidden
                  >
                    {f.name.trim().charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{f.name}</span>
                    <span className="block text-sm text-muted-foreground">
                      {ROLE_LABELS[f.role as Role] ?? 'Member'}
                      {statusNote(f.status, f.role)}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div className={`rounded-lg border bg-card p-4 ${families.length > 0 ? 'mt-6' : ''}`}>
          {families.length > 0 && (
            <p className="mb-3 text-sm text-muted-foreground">Invited to another family?</p>
          )}
          <JoinFamilyForm />
        </div>

        {startFamilyEnabled() && (
          <div className="mt-6 rounded-lg border border-dashed p-4 text-center text-sm">
            <p className="text-muted-foreground">Organizing for a family that isn&apos;t on HomeKin yet?</p>
            <Link href="/onboarding" className="mt-1 inline-block font-medium text-primary hover:underline">
              Start a new family
            </Link>
          </div>
        )}

        <div className="mt-8 flex justify-center">
          <SignOutButton />
        </div>
      </div>
    </main>
  )
}

/** Why a family in the list can't be used normally yet, if it can't. */
function statusNote(status: FamilyStatus, role: string): string {
  switch (status) {
    case 'setup':
      return role === 'admin' ? ' · setup not finished' : ' · not open yet'
    case 'pending_approval':
      return ' · waiting for approval'
    case 'suspended':
      return ' · suspended'
    default:
      return ''
  }
}
