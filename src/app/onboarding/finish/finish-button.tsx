'use client'

import { useActionState, useEffect } from 'react'
import { finishOnboarding, type OnboardingState } from '@/lib/actions/onboarding'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'

export function FinishButton({ label }: { label: string }) {
  const [state, action, pending] = useActionState<OnboardingState>(finishOnboarding, {
    status: 'idle',
  })

  // A full load into the app, so the browser client uses the new family.
  useEffect(() => {
    if (state.status === 'done') window.location.assign(state.next)
  }, [state])

  return (
    <form action={action} className="space-y-3">
      {state.status === 'error' && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" className="w-full" disabled={pending || state.status === 'done'}>
        {pending ? 'Finishing...' : label}
      </Button>
    </form>
  )
}
