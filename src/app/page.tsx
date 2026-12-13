import Link from 'next/link'
import {
  ArrowRight,
  CalendarHeart,
  Camera,
  GitBranch,
  HandCoins,
  KeyRound,
  ShieldCheck,
  Users,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ReunionPreview } from '@/components/layout/auth-shell'
import { startFamilyEnabled } from '@/lib/feature-flags'

/**
 * The public front door.
 *
 * Deliberately static — it reads no cookies, so it prerenders and a first-time
 * visitor gets it instantly. Signed-in visitors never see it: the middleware
 * already resolves the session on every path and sends them to /dashboard from
 * there (see src/proxy.ts), which keeps the auth check off this page.
 *
 * Every name shown is invented: this page is public.
 */

export const metadata = {
  title: 'HomeKin — keep the whole family in one place',
  description:
    "HomeKin holds your family's directory, its tree and every moving part of a reunion.",
}

type Tint = 'clay' | 'wheat' | 'sage' | 'teal' | 'plum' | 'lilac'

const FEATURES: { icon: typeof Users; tint: Tint; title: string; body: string }[] = [
  {
    icon: CalendarHeart,
    tint: 'clay',
    title: 'Reunions, start to finish',
    body: "From the first 'would you come?' through dates, events and signups — each stage leads with what it needs from you.",
  },
  {
    icon: GitBranch,
    tint: 'sage',
    title: 'A tree that draws itself',
    body: 'Record parents, children and partners once. The tree follows, colour-coded by branch.',
  },
  {
    icon: Users,
    tint: 'teal',
    title: 'A directory that respects privacy',
    body: 'Everyone chooses who sees their phone, address, email and birthday — enforced when the data is read.',
  },
  {
    icon: HandCoins,
    tint: 'wheat',
    title: 'Money without the awkward texts',
    body: 'Everyone sees what they owe for each event, pays by card or reports cash, and the committee confirms it — no spreadsheet.',
  },
  {
    icon: Camera,
    tint: 'plum',
    title: 'Every photo, one album',
    body: 'Everyone uploads from their phone during the weekend. Nobody has to chase the pictures afterwards.',
  },
  {
    icon: ShieldCheck,
    tint: 'lilac',
    title: 'Private by design',
    body: 'Each family has its own space. Nobody wanders in — relatives join with an invite code.',
  },
]

const START_STEPS = [
  {
    title: 'Start your family',
    body: 'Name your family space and add the first few relatives, or import a spreadsheet.',
  },
  {
    title: 'Send the invite',
    body: 'One link or code. Relatives sign up and land straight in your family.',
  },
  {
    title: 'Plan it together',
    body: 'Gauge interest, pick dates, post events and collect payments — all in one place.',
  },
]

/** While new families can't be started here, the only way in is an invite. */
const JOIN_STEPS = [
  {
    title: 'Get your invite',
    body: 'A relative sends you a link or a short code from your family’s HomeKin.',
  },
  {
    title: 'Sign up with it',
    body: 'Create your login with the code and you land in your family’s private space.',
  },
  {
    title: 'Find your people',
    body: 'Browse the directory and tree, and sign up for the next reunion.',
  },
]

function tintStyle(tint: Tint) {
  return {
    backgroundColor: `hsl(var(--tree-tint-${tint}))`,
    color: `hsl(var(--tree-tint-${tint}-ink))`,
  }
}

export default function LandingPage() {
  const canStart = startFamilyEnabled()

  return (
    <div className="overflow-x-clip">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Link href="/" className="flex items-center gap-2" aria-label="HomeKin home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/homekin-mark.svg" alt="" width={36} height={36} className="h-9 w-9 rounded-xl" />
          <span className="font-serif text-xl font-bold tracking-tight">HomeKin</span>
        </Link>
        <div className="flex items-center gap-2">
          {/* On a phone the hero's "I already have an account" does this job. */}
          <Button asChild variant="ghost" className="hidden rounded-full sm:inline-flex">
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild className="rounded-full">
            <Link href={canStart ? '/signup/start' : '/signup'}>
              {canStart ? 'Start a family' : 'Join with a code'}
            </Link>
          </Button>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="mx-auto grid max-w-6xl items-center gap-14 px-6 pb-20 pt-10 sm:pt-16 lg:grid-cols-[1.1fr_1fr]">
          <div className="animate-rise">
            <p className="inline-flex items-center gap-2 rounded-full border border-sage/25 bg-card/70 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-sage">
              For extended families
            </p>
            <h1 className="mt-6 text-4xl font-bold leading-[1.05] tracking-tight sm:text-6xl">
              Keep the whole family close —{' '}
              <span className="text-gradient">and get the reunion planned.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
              HomeKin holds your family&apos;s directory, its tree and every moving part of a
              reunion: who&apos;s interested, what&apos;s happening, who&apos;s coming and who still
              owes what.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Button asChild size="lg" className="rounded-full px-8">
                <Link href={canStart ? '/signup/start' : '/signup'}>
                  {canStart ? 'Start your family' : 'Join with an invite code'}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline" className="rounded-full px-7">
                <Link href="/login">I already have an account</Link>
              </Button>
            </div>
            <p className="mt-5 flex items-center gap-2 text-sm text-muted-foreground">
              <KeyRound className="h-4 w-4" aria-hidden />
              Invite only. Your family&apos;s space is never public.
            </p>
          </div>

          <div className="relative">
            <div className="absolute -inset-6 -z-10 rounded-[3rem] bg-hero opacity-90 blur-0 sm:-inset-10" aria-hidden />
            <div className="absolute -inset-6 -z-10 rounded-[3rem] bg-dots opacity-60 sm:-inset-10" aria-hidden />
            <div className="px-2 py-10 sm:px-6">
              <ReunionPreview />
              <div className="ml-auto mt-[-0.75rem] w-64 rotate-[2deg] rounded-2xl bg-card p-4 shadow-lift ring-1 ring-border/50">
                <p className="text-xs font-semibold uppercase tracking-wider text-sage">Saturday</p>
                <p className="mt-1 font-semibold">Lakeside cookout</p>
                <p className="text-sm text-muted-foreground">12:00 · Pavilion B · 31 going</p>
              </div>
            </div>
          </div>
        </section>

        {/* Features */}
        <section className="mx-auto max-w-6xl px-6 py-16">
          <div className="max-w-2xl">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Everything the family needs, nothing it doesn&apos;t</h2>
            <p className="mt-3 text-lg text-muted-foreground">
              Built for the cousin who ends up organizing — and for the grandparents who just want to know when to show up.
            </p>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, tint, title, body }) => (
              <div key={title} className="rounded-2xl border border-border/70 bg-card p-6 shadow-card card-hover">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl" style={tintStyle(tint)}>
                  <Icon className="h-6 w-6" strokeWidth={1.75} aria-hidden />
                </span>
                <h3 className="mt-5 text-xl font-semibold tracking-tight">{title}</h3>
                <p className="mt-2 leading-relaxed text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* How it works */}
        <section className="mx-auto max-w-6xl px-6 py-16">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
            {canStart ? 'Up and running in an evening' : 'Joining takes a minute'}
          </h2>
          <ol className="mt-10 grid gap-6 md:grid-cols-3">
            {(canStart ? START_STEPS : JOIN_STEPS).map((step, i) => (
              <li key={step.title} className="relative rounded-2xl bg-card/60 p-6 ring-1 ring-border/60">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary font-serif text-lg font-bold text-primary-foreground shadow-[0_6px_16px_-8px_hsl(var(--primary)/0.8)]">
                  {i + 1}
                </span>
                <h3 className="mt-4 text-lg font-semibold">{step.title}</h3>
                <p className="mt-1.5 text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Closing call to action */}
        <section className="mx-auto max-w-6xl px-6 pb-20 pt-8">
          <div className="relative overflow-hidden rounded-3xl bg-hero px-8 py-14 text-center text-white shadow-lift sm:px-16">
            <div className="pointer-events-none absolute inset-0 bg-dots opacity-50" aria-hidden />
            <div className="relative">
              <h2 className="mx-auto max-w-2xl text-3xl font-bold leading-tight sm:text-4xl">
                The next reunion starts with one link.
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-white/85">
                {canStart
                  ? 'Set up your family space and send the invite tonight.'
                  : 'Got an invite code from a relative? You’re one step away.'}
              </p>
              <Button asChild size="lg" className="mt-8 rounded-full bg-white px-8 text-primary hover:bg-white/90">
                <Link href={canStart ? '/signup/start' : '/signup'}>
                  {canStart ? 'Start your family' : 'Join your family'}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      {/* Reachable without an account on purpose: App Store Connect needs a
          privacy policy URL it can open, and a reviewer reads both of these
          before signing up for anything. */}
      <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 border-t border-border/60 px-6 py-8 text-sm text-muted-foreground">
        <span>© HomeKin</span>
        <nav className="flex gap-6">
          <Link className="hover:text-foreground" href="/terms">
            Terms of Use
          </Link>
          <Link className="hover:text-foreground" href="/privacy">
            Privacy Policy
          </Link>
        </nav>
      </footer>
    </div>
  )
}
