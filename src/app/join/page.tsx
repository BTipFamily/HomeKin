import Link from 'next/link'
import { redirect } from 'next/navigation'
import { UserPlus } from 'lucide-react'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { getMyFamilies } from '@/lib/family-context'
import { familyOfCodeIfMember } from '@/lib/member-linking'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { JoinFamilyForm } from './join-family-form'

/**
 * Joining a family with a login you already have. Invite links (/signup?code=)
 * land here when the person is signed in; signed out, the proxy sends them to
 * signup with the code instead.
 *
 * Outside the (app) group: a login in no family yet must be able to use it.
 */
export default async function JoinPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>
}) {
  const { code } = await searchParams
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect(code ? `/signup?code=${encodeURIComponent(code)}` : '/login?next=/join')

  // An invite link for a family they're already in (an old invite email,
  // opened again) goes straight to that family, as it did before this page
  // existed, and leaves the code alone.
  const alreadyIn = await familyOfCodeIfMember(createServiceClient(), user.id, code)
  if (alreadyIn) redirect(`/families/select?id=${alreadyIn}&next=/dashboard`)

  const families = await getMyFamilies()

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="w-full max-w-sm animate-rise">
        <Card>
          <CardHeader>
            <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <UserPlus className="h-6 w-6" />
            </span>
            <CardTitle>Join a family</CardTitle>
            <CardDescription>
              {families.length > 0
                ? "Enter the invite code a relative gave you. You'll keep your other families and can switch between them from the menu at the top."
                : 'Enter the invite code a relative gave you.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <JoinFamilyForm defaultCode={code ?? ''} />
            <p className="text-center text-xs text-muted-foreground">Signed in as {user.email}</p>
          </CardContent>
        </Card>
        <div className="mt-4 text-center text-sm">
          <Link href={families.length > 0 ? '/dashboard' : '/families'} className="text-muted-foreground hover:underline">
            Back
          </Link>
        </div>
      </div>
    </main>
  )
}
