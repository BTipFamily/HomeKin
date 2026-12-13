import Link from 'next/link'
import { CalendarHeart, Camera, GitBranch } from 'lucide-react'

/**
 * The frame around sign-in, signup and joining: the form on one side and, on a
 * wide screen, a warm panel that shows what's waiting on the other side of it.
 * Someone signing up from an invite link has usually never seen HomeKin, so
 * the panel answers "what is this?" without a click.
 *
 * Every name in the preview is invented. Never put a real family here: this
 * page is public.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-4 py-8 sm:px-8">
        <Link href="/" className="flex items-center gap-2 self-start" aria-label="HomeKin home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/homekin-mark.svg" alt="" width={36} height={36} className="h-9 w-9 rounded-xl" />
          <span className="font-serif text-xl font-bold tracking-tight">HomeKin</span>
        </Link>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm animate-rise">{children}</div>
        </div>
        <p className="text-center text-xs text-muted-foreground">
          <Link href="/privacy" className="hover:text-foreground">Privacy</Link>
          <span className="mx-2" aria-hidden>·</span>
          <Link href="/terms" className="hover:text-foreground">Terms</Link>
        </p>
      </div>

      <aside className="relative hidden overflow-hidden bg-hero p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute inset-0 bg-dots opacity-50 [mask-image:radial-gradient(80%_70%_at_70%_30%,black,transparent)]" />
        <div className="relative">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/70">For extended families</p>
          <h2 className="mt-4 max-w-md text-4xl font-bold leading-tight xl:text-5xl">
            Where the whole family meets.
          </h2>
          <p className="mt-4 max-w-md text-lg text-white/80">
            The directory, the tree and every part of the reunion, kept private to your family.
          </p>
        </div>

        <div className="relative mx-auto w-full max-w-md">
          <ReunionPreview />
        </div>

        <ul className="relative grid gap-3 rounded-2xl bg-black/20 p-4 text-sm text-white backdrop-blur-sm xl:grid-cols-3">
          <li className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 shrink-0" aria-hidden /> A tree that draws itself
          </li>
          <li className="flex items-center gap-2">
            <CalendarHeart className="h-4 w-4 shrink-0" aria-hidden /> Events and signups
          </li>
          <li className="flex items-center gap-2">
            <Camera className="h-4 w-4 shrink-0" aria-hidden /> Everyone&apos;s photos
          </li>
        </ul>
      </aside>
    </div>
  )
}

const PREVIEW_FACES = [
  { initials: 'MR', tint: 'clay' },
  { initials: 'JR', tint: 'sage' },
  { initials: 'AL', tint: 'teal' },
  { initials: 'TO', tint: 'plum' },
  { initials: 'DK', tint: 'wheat' },
] as const

/** A small, invented reunion card: what the dashboard looks like once you're in. */
export function ReunionPreview() {
  return (
    <div className="rotate-[-1.5deg] rounded-3xl bg-white/95 p-6 text-foreground shadow-[0_30px_60px_-20px_rgba(40,10,0,0.55)] ring-1 ring-white/40 dark:bg-card">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">Next up</p>
          <p className="mt-1 font-serif text-2xl font-bold leading-tight">Rivera Family Reunion</p>
          <p className="mt-1 text-sm text-muted-foreground">Jul 17–19 · Lake Harmon, MN</p>
        </div>
        <div className="rounded-2xl bg-gold-surface px-3 py-2 text-center text-gold-foreground">
          <p className="font-serif text-3xl font-bold leading-none tabular-nums">42</p>
          <p className="mt-1 text-[10px] font-semibold uppercase tracking-wider">days</p>
        </div>
      </div>
      <div className="mt-5 flex items-center justify-between border-t pt-4">
        <div className="flex -space-x-2">
          {PREVIEW_FACES.map((f) => (
            <span
              key={f.initials}
              className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold ring-2 ring-white dark:ring-card"
              style={{
                backgroundColor: `hsl(var(--tree-tint-${f.tint}))`,
                color: `hsl(var(--tree-tint-${f.tint}-ink))`,
              }}
            >
              {f.initials}
            </span>
          ))}
        </div>
        <p className="text-sm">
          <span className="font-semibold">38 coming</span>
          <span className="text-muted-foreground"> · 6 maybe</span>
        </p>
      </div>
    </div>
  )
}
