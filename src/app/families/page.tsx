import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Users, ChevronRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getMyFamilies } from '@/lib/family-context'
import { SignOutButton } from './sign-out-button'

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
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <Users className="mx-auto mb-3 h-10 w-10 text-primary" />
          <h1 className="text-2xl font-bold">
            {families.length > 0 ? 'Which family?' : "You're not in a family yet"}
          </h1>
          <p className="mt-2 text-muted-foreground">
            {families.length > 0
              ? 'You belong to more than one family on HomeKin. Pick one — you can switch any time from the menu at the top.'
              : 'To join your family, open the invite link a relative sent you, or ask them for one.'}
          </p>
        </div>

        {families.length > 0 && (
          <ul className="space-y-2">
            {families.map((f) => (
              <li key={f.family_id}>
                <Link
                  href={`/families/select?id=${f.family_id}`}
                  className="flex items-center justify-between rounded-lg border bg-card p-4 transition-colors hover:bg-accent"
                >
                  <span>
                    <span className="block font-medium">{f.name}</span>
                    <span className="block text-sm text-muted-foreground">
                      {f.role === 'admin' ? 'Admin' : f.role === 'committee' ? 'Committee' : 'Member'}
                      {f.status !== 'active' && ' · not open yet'}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-8 flex justify-center">
          <SignOutButton />
        </div>
      </div>
    </main>
  )
}
