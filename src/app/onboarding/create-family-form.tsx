'use client'

import { useActionState, useEffect } from 'react'
import { createFamily, type OnboardingState } from '@/lib/actions/onboarding'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'

export function CreateFamilyForm({ defaultName }: { defaultName: string }) {
  const [state, action, pending] = useActionState<OnboardingState, FormData>(createFamily, {
    status: 'idle',
  })

  // A full load, so the browser Supabase client starts over in the new family.
  useEffect(() => {
    if (state.status === 'done') window.location.assign(state.next)
  }, [state])

  return (
    <form action={action} className="space-y-4">
      {state.status === 'error' && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      <div className="space-y-2">
        <Label htmlFor="family_name">Family name</Label>
        <Input
          id="family_name"
          name="family_name"
          placeholder="The Johnson Family"
          maxLength={80}
          required
        />
        <p className="text-xs text-muted-foreground">
          What everyone will see when they join. You can change it later.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="your_name">Your name</Label>
        <Input id="your_name" name="your_name" defaultValue={defaultName} maxLength={120} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="family_branch">Your branch of the family (optional)</Label>
        <Input id="family_branch" name="family_branch" placeholder="e.g. Grandma Ruth's side" maxLength={120} />
      </div>
      <Button type="submit" className="w-full" disabled={pending || state.status === 'done'}>
        {pending ? 'Creating your family...' : 'Create my family'}
      </Button>
    </form>
  )
}
