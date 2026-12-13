import Link from 'next/link'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getSetupFamily } from '@/lib/onboarding'
import { FAMILY_COOKIE } from '@/lib/family'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { GenerateInviteForm } from '@/app/(app)/admin/invite/generate-form'
import { OnboardingSteps } from '../steps'

/**
 * Step 3: invite people. Optional — the same tools live under Admin afterwards.
 * Codes made now only work once the family is open.
 */
export default async function OnboardingInvitePage() {
  const setup = await getSetupFamily()
  if (!setup) redirect('/onboarding')

  // The invite form acts in the active family. Someone resuming on another
  // device may not have it active yet; the select route sets it and comes back.
  const cookieFamily = (await cookies()).get(FAMILY_COOKIE)?.value
  if (cookieFamily !== setup.family_id) {
    redirect(`/families/select?id=${setup.family_id}&next=/onboarding/invite`)
  }

  return (
    <>
      <OnboardingSteps current="invite" />
      <Card>
        <CardHeader>
          <CardTitle>Invite your family</CardTitle>
          <CardDescription>
            Each invite link lets one person join {setup.name}. Make a few now, or skip this and do
            it any time from Admin. Links start working once your family is open.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <GenerateInviteForm />
          <p className="text-sm text-muted-foreground">
            Have a list of relatives already? Once you&apos;re in, Directory → Import adds everyone
            from a spreadsheet in one go.
          </p>
          <Button asChild className="w-full">
            <Link href="/onboarding/finish">Continue</Link>
          </Button>
        </CardContent>
      </Card>
    </>
  )
}
