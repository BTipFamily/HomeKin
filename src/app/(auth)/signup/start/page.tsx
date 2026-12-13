'use client'

import { useState, useTransition } from 'react'
import { createClient } from '@/lib/supabase/client'
import { startFamilySignup } from '@/lib/actions/signup'
import { explainAuthEmailError, isObfuscatedExistingUser } from '@/lib/signup-confirmation'
import { startFamilyEnabled } from '@/lib/feature-flags'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Eye, EyeOff, Mail } from 'lucide-react'

/**
 * Step one of starting a family: the organizer's own account.
 *
 * Nothing about the family is asked here. The account has to exist and the
 * address has to be confirmed first; the confirmation link brings them to
 * /onboarding, where the family is named and made.
 */
export default function StartFamilySignupPage() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [submitting, startSubmit] = useTransition()

  if (!startFamilyEnabled()) {
    return (
      <Shell>
        <Card>
          <CardHeader>
            <CardTitle>Not open yet</CardTitle>
            <CardDescription>
              New families can&apos;t sign up on HomeKin just yet. If a relative invited you, use the
              link they sent.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <a href="/signup" className="text-sm font-medium text-primary hover:underline">
              I have an invite code
            </a>
          </CardContent>
        </Card>
      </Shell>
    )
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (password.length < 8) {
      setError('Password must be at least 8 characters.')
      return
    }
    setError('')

    startSubmit(async () => {
      const result = await startFamilySignup({ name, email, password })
      switch (result.status) {
        case 'sent':
          setSentTo(result.email)
          return
        case 'account_active':
          await signInAndContinue()
          return
        case 'delivery_unavailable':
          await signUpViaSupabaseMailer()
          return
        case 'invalid_code':
          // Not reachable: no code is involved.
          setError('Something went wrong. Please try again.')
          return
        case 'error':
          setError(result.message)
          return
      }
    })
  }

  /** Email confirmation is switched off: sign in and go straight on. */
  async function signInAndContinue() {
    const supabase = createClient()
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
    if (signInError) {
      setError(signInError.message)
      return
    }
    window.location.href = '/onboarding'
  }

  /** For deployments where HomeKin cannot send email itself. */
  async function signUpViaSupabaseMailer() {
    const supabase = createClient()
    const { data, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { name, intent: 'start_family' },
        emailRedirectTo: `${window.location.origin}/api/auth/callback?next=/onboarding`,
      },
    })
    if (authError) {
      setError(explainAuthEmailError(authError.message) ?? authError.message)
      return
    }
    if (data.session) {
      window.location.href = '/onboarding'
      return
    }
    if (isObfuscatedExistingUser(data.user)) {
      setError(
        'That email address already has an account. Sign in, then choose "Start a new family" from the family menu.'
      )
      return
    }
    setSentTo(email.trim().toLowerCase())
  }

  if (sentTo) {
    return (
      <Shell>
        <Card>
          <CardHeader>
            <Mail className="mb-2 h-8 w-8 text-primary" />
            <CardTitle>Check your email</CardTitle>
            <CardDescription>
              We sent a link to <strong>{sentTo}</strong>. Open it to confirm your address, and
              you&apos;ll go straight on to setting up your family.
            </CardDescription>
          </CardHeader>
        </Card>
      </Shell>
    )
  }

  return (
    <Shell>
      <Card>
        <CardHeader>
          <CardTitle>Start your family on HomeKin</CardTitle>
          <CardDescription>
            First, your own account. Next you&apos;ll name your family and invite everyone else.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label htmlFor="name">Your name</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Smith"
                autoComplete="name"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="jane@example.com"
                autoComplete="email"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="text-xs text-muted-foreground">At least 8 characters.</p>
            </div>
            <Button type="submit" className="w-full" disabled={submitting}>
              {submitting ? 'Creating account...' : 'Create my account'}
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Joining a relative&apos;s family instead?{' '}
            <a href="/signup" className="font-medium text-primary hover:underline">
              Use your invite code
            </a>
          </p>
        </CardContent>
      </Card>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-muted/30 px-4">
      <div className="mb-8 text-center">
        <h1 className="text-3xl font-bold text-primary">HomeKin</h1>
        <p className="mt-1 text-muted-foreground">Your family reunion, all in one place</p>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </div>
  )
}
