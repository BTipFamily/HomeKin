import { redirect } from 'next/navigation'
import { getSetupFamily } from '@/lib/onboarding'
import { familyRequiresApproval } from '@/lib/feature-flags'
import { PartyPopper } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { OnboardingSteps } from '../steps'
import { FinishButton } from './finish-button'

/** Step 4: open the family (or send it for approval). */
export default async function OnboardingFinishPage() {
  const setup = await getSetupFamily()
  if (!setup) redirect('/onboarding')

  const needsApproval = familyRequiresApproval()

  return (
    <>
      <OnboardingSteps current="finish" />
      <Card className="overflow-hidden">
        <div className="relative bg-hero px-6 py-8 text-center text-white">
          <div className="pointer-events-none absolute inset-0 bg-dots opacity-50" aria-hidden />
          <PartyPopper className="relative mx-auto h-10 w-10" aria-hidden />
          <p className="relative mt-3 font-serif text-2xl font-bold">{setup.name}</p>
          <p className="relative mt-1 text-sm text-white/80">Your family has a home.</p>
        </div>
        <CardHeader>
          <CardTitle>{needsApproval ? 'Almost there' : 'Ready to go'}</CardTitle>
          <CardDescription>
            {needsApproval
              ? `HomeKin reviews new families before relatives can join. You can start setting up ${setup.name} right away; invite links start working once it's approved.`
              : `Open ${setup.name} and your invite links start working straight away.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FinishButton label={needsApproval ? 'Finish setup' : 'Open my family'} />
        </CardContent>
      </Card>
    </>
  )
}
