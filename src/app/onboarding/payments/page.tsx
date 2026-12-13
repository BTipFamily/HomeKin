import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSetupFamily } from '@/lib/onboarding'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { OnboardingSteps } from '../steps'

/**
 * Step 2: where reunion payments go.
 *
 * A placeholder until Stripe Connect (phase 5), when this step connects the
 * organizer's own Stripe account and bank. Starting a family stays switched off
 * in production until then (NEXT_PUBLIC_START_FAMILY_ENABLED), so no family
 * that reaches this page in production takes card payments into the platform's
 * account.
 */
export default async function OnboardingPaymentsPage() {
  const setup = await getSetupFamily()
  if (!setup) redirect('/onboarding')

  return (
    <>
      <OnboardingSteps current="payments" />
      <Card>
        <CardHeader>
          <CardTitle>Collecting reunion costs</CardTitle>
          <CardDescription>
            Relatives will be able to pay their share of reunion costs by card, straight into your
            family&apos;s bank account. Connecting your account to Stripe is coming soon.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Until then you can record cash, check and Zelle payments in HomeKin, and everyone can see
            what they owe.
          </p>
          <Button asChild className="w-full">
            <Link href="/onboarding/invite">Continue</Link>
          </Button>
        </CardContent>
      </Card>
    </>
  )
}
