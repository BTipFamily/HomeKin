import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getSetupFamily } from '@/lib/onboarding'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { OnboardingSteps } from './steps'
import { CreateFamilyForm } from './create-family-form'

/** Step 1: name the family. Someone already part way through goes on to the next step. */
export default async function OnboardingPage() {
  const setup = await getSetupFamily()
  if (setup) redirect('/onboarding/payments')

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const metaName = (user?.user_metadata as { name?: string } | undefined)?.name ?? ''

  return (
    <>
      <OnboardingSteps current="family" />
      <Card>
        <CardHeader>
          <CardTitle>Name your family</CardTitle>
          <CardDescription>
            Your family gets its own private space on HomeKin: a directory, a family tree, reunions,
            photos and chat that only the people you invite can see.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CreateFamilyForm defaultName={metaName} />
        </CardContent>
      </Card>
    </>
  )
}
