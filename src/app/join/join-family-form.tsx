'use client'

import { useActionState, useEffect } from 'react'
import { joinFamilyWithCode, type JoinFamilyState } from '@/lib/actions/join-family'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'

export function JoinFamilyForm({ defaultCode = '' }: { defaultCode?: string }) {
  const [state, action, pending] = useActionState<JoinFamilyState, FormData>(joinFamilyWithCode, {
    status: 'idle',
  })

  // A full load, so the browser Supabase client starts over in the new family.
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
      <div className="space-y-2">
        <Label htmlFor="code">Invite code</Label>
        <Input
          id="code"
          name="code"
          key={state.status === 'error' ? state.code : 'initial'}
          defaultValue={state.status === 'error' ? (state.code ?? defaultCode) : defaultCode}
          placeholder="ABCD1234"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="font-mono uppercase tracking-wider"
          required
        />
      </div>
      <Button type="submit" className="w-full" disabled={pending || state.status === 'done'}>
        {pending ? 'Joining...' : 'Join family'}
      </Button>
    </form>
  )
}
