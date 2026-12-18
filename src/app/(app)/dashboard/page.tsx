import { isCommitteeRole } from '@/lib/roles'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Camera,
  GitBranch,
  MapPin,
  PartyPopper,
  Plus,
  Settings,
  Shield,
  Sparkles,
  Users,
} from 'lucide-react'
import { getUnreadCounts } from '@/lib/actions/chat'
import { getActiveFamily } from '@/lib/family-context'
import { formatDateRange } from '@/lib/reunion-hub'
import { pickFeatured, reunionTiming, todayIso, type ReunionTiming } from '@/lib/countdown'
import { getInitials } from '@/lib/utils'
import type { Reunion } from '@/types/database'

interface DashboardPageProps {
  searchParams: Promise<{ deleted?: string; warning?: string }>
}

/**
 * Home. Ordered by what someone opening the app wants first (serial position):
 * the next reunion and how close it is, then the people, then the rest. The
 * featured reunion is the one thing on the page with real visual weight, so
 * the eye has somewhere to land.
 */
export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const { deleted, warning } = await searchParams
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: member } = await supabase
    .from('members')
    .select('id, name, role, photo_url')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const [{ data: reunionRows }, { count: memberCount }, { data: faces }, family, unread] =
    await Promise.all([
      supabase.from('reunions').select('*').order('year', { ascending: false }),
      supabase.from('members').select('*', { count: 'exact', head: true }),
      // Photos first: the strip is there to look like the family.
      supabase
        .from('members')
        .select('id, name, photo_url')
        .order('photo_url', { ascending: true, nullsFirst: false })
        .order('name', { ascending: true })
        .limit(8),
      getActiveFamily(),
      // One round-trip for every reunion at once, rather than a pair each.
      getUnreadCounts(),
    ])

  const reunions = (reunionRows ?? []) as Reunion[]
  const canManage = isCommitteeRole(member.role)
  const today = todayIso()
  const featured = pickFeatured(reunions, today)
  const others = reunions.filter((r) => r.id !== featured?.id)
  const firstName = member.name.split(' ')[0]

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Confirmation for a reunion deleted from its (now gone) manage page. */}
      {deleted && (
        <div
          className={`mb-6 rounded-2xl border p-4 text-sm ${
            warning
              ? 'border-warning-border bg-warning-surface text-warning-foreground'
              : 'border-success-border bg-success-surface text-success-foreground'
          }`}
        >
          <p className="font-medium">&ldquo;{deleted}&rdquo; has been deleted.</p>
          {warning && <p className="mt-1">{warning}</p>}
        </div>
      )}

      {/* Greeting and the family's faces */}
      <div className="mb-8 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between animate-rise">
        <div>
          {family && (
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sage">{family.name}</p>
          )}
          <h1 className="mt-1 text-3xl font-bold tracking-tight sm:text-4xl">
            Welcome back, <span className="text-gradient">{firstName}</span>
          </h1>
        </div>
        <Link
          href="/directory"
          className="group flex items-center gap-3 self-start rounded-full border border-border/70 bg-card/80 py-1.5 pl-1.5 pr-4 shadow-card transition-colors hover:border-primary/30 sm:self-auto"
        >
          <div className="flex -space-x-2.5">
            {(faces ?? []).slice(0, 6).map((f) => (
              <Avatar key={f.id} className="h-9 w-9 ring-2 ring-card">
                {f.photo_url && <AvatarImage src={f.photo_url} alt="" className="object-cover" />}
                <AvatarFallback className="text-xs">{getInitials(f.name)}</AvatarFallback>
              </Avatar>
            ))}
          </div>
          <span className="text-sm">
            <span className="font-semibold">{memberCount ?? 0}</span>{' '}
            <span className="text-muted-foreground">in the family</span>
          </span>
          <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>

      {/* Next up */}
      {featured ? (
        <FeaturedReunion
          reunion={featured}
          timing={reunionTiming(featured, today)}
          unread={unread[featured.id]}
          canManage={canManage}
        />
      ) : (
        <NoReunionYet canManage={canManage} />
      )}

      {/* A face is how relatives who have not met in years find each other in
          the directory and the chat, so a missing one is worth one prompt. */}
      {!member.photo_url && (
        <div className="mt-6 flex flex-col gap-4 rounded-2xl border border-gold/30 bg-gold-surface p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gold/20 text-gold-foreground">
              <Camera className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <p className="font-semibold text-gold-foreground">Add a photo so the family recognises you</p>
              <p className="text-sm text-gold-foreground/80">
                It shows next to your name in the directory, the tree and the chat.
              </p>
            </div>
          </div>
          <Button asChild className="shrink-0">
            <Link href={`/directory/${member.id}/edit`}>Add a photo</Link>
          </Button>
        </div>
      )}

      {/* The rest of the family's reunions */}
      {(others.length > 0 || (featured && canManage)) && (
        <section className="mt-10">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xl font-semibold">{others.length > 0 ? 'All reunions' : 'Reunions'}</h2>
            {canManage && (
              <Button asChild size="sm" variant="outline">
                <Link href="/reunion/new">
                  <Plus className="h-4 w-4" />
                  New reunion
                </Link>
              </Button>
            )}
          </div>
          {others.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {others.map((reunion) => (
                <ReunionCard
                  key={reunion.id}
                  reunion={reunion}
                  timing={reunionTiming(reunion, today)}
                  unread={unread[reunion.id]}
                  canManage={canManage}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Everywhere else, in four */}
      <section className="mt-10">
        <h2 className="mb-4 text-xl font-semibold">Around the family</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Shortcut href="/directory" icon={Users} tint="clay" title="Directory" text="Find anyone, and how to reach them" />
          <Shortcut href="/family-tree" icon={GitBranch} tint="sage" title="Family tree" text="See where the branches meet" />
          <Shortcut href="/guides" icon={BookOpen} tint="teal" title="Guides" text="How to do anything here" />
          {member.role === 'admin' ? (
            <Shortcut href="/admin" icon={Shield} tint="plum" title="Admin" text="Members, invites and reports" />
          ) : (
            <Shortcut href={`/directory/${member.id}/edit`} icon={Sparkles} tint="plum" title="Your profile" text="Keep your details current" />
          )}
        </div>
      </section>
    </div>
  )
}

/** The hero: the reunion that matters most right now, with how close it is. */
function FeaturedReunion({
  reunion,
  timing,
  unread,
  canManage,
}: {
  reunion: Reunion
  timing: ReunionTiming
  unread?: { chat: number; announcements: number }
  canManage: boolean
}) {
  const dates = formatDateRange(reunion.start_date, reunion.end_date)
  const unreadTotal = (unread?.chat ?? 0) + (unread?.announcements ?? 0)

  return (
    <section className="relative overflow-hidden rounded-3xl bg-hero p-6 text-white shadow-lift sm:p-8 animate-rise">
      <div className="pointer-events-none absolute inset-0 bg-dots opacity-60 [mask-image:linear-gradient(to_left,black,transparent_70%)]" />
      <div className="relative flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wider backdrop-blur">
              {timing.kind === 'happening'
                ? 'Happening now'
                : timing.kind === 'past'
                  ? 'Most recent'
                  : 'Next up'}
            </span>
            {/* On a phone the big countdown block would push everything else
                off screen, so it rides along as a chip here instead. */}
            {timing.kind === 'upcoming' && (
              <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-primary md:hidden">
                {timing.days} {timing.days === 1 ? 'day' : 'days'} to go
              </span>
            )}
            {unreadTotal > 0 && (
              <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-primary">
                {unreadTotal > 99 ? '99+' : unreadTotal} new
              </span>
            )}
          </div>
          <h2 className="mt-4 text-3xl font-bold leading-tight sm:text-4xl">{reunion.name}</h2>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-white/85">
            {dates && (
              <span className="flex items-center gap-1.5">
                <Calendar className="h-4 w-4" aria-hidden />
                {dates}
              </span>
            )}
            {reunion.location_name && (
              <span className="flex items-center gap-1.5">
                <MapPin className="h-4 w-4" aria-hidden />
                {reunion.location_name}
              </span>
            )}
          </div>
          {reunion.description && (
            <p className="mt-4 line-clamp-2 max-w-xl text-white/80">{reunion.description}</p>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild size="lg" className="bg-white text-primary shadow-lg hover:bg-white/90">
              <Link href={`/reunion/${reunion.id}`}>
                Open reunion
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="ghost"
              className="bg-white/10 text-white hover:bg-white/20 hover:text-white"
            >
              <Link href={`/reunion/${reunion.id}/${timing.kind === 'past' ? 'photos' : 'events'}`}>
                {timing.kind === 'past' ? <Camera className="h-4 w-4" /> : <Calendar className="h-4 w-4" />}
                {timing.kind === 'past' ? 'See the photos' : 'See events'}
              </Link>
            </Button>
            {canManage && (
              <Button
                asChild
                size="icon"
                variant="ghost"
                className="h-12 w-12 bg-white/10 text-white hover:bg-white/20 hover:text-white"
                title="Manage this reunion"
              >
                <Link href={`/reunion/${reunion.id}/manage`}>
                  <Settings className="h-5 w-5" />
                  <span className="sr-only">Manage this reunion</span>
                </Link>
              </Button>
            )}
          </div>
        </div>

        <div className={timing.kind === 'upcoming' ? 'hidden md:block' : undefined}>
          <Countdown timing={timing} year={reunion.year} />
        </div>
      </div>
    </section>
  )
}

/** The big number: days to go, or what the moment is instead. */
function Countdown({ timing, year }: { timing: ReunionTiming; year: number }) {
  if (timing.kind === 'upcoming') {
    return (
      <div className="shrink-0 rounded-2xl bg-black/20 px-6 py-5 text-center ring-1 ring-white/20 backdrop-blur-sm md:min-w-44">
        <p className="font-serif text-6xl font-bold leading-none tabular-nums">{timing.days}</p>
        <p className="mt-2 text-sm font-medium uppercase tracking-wider text-white/80">
          {timing.days === 1 ? 'day to go' : 'days to go'}
        </p>
      </div>
    )
  }
  if (timing.kind === 'happening') {
    return (
      <div className="flex shrink-0 items-center gap-3 rounded-2xl bg-black/20 px-6 py-5 ring-1 ring-white/20 backdrop-blur-sm">
        <PartyPopper className="h-8 w-8" aria-hidden />
        <p className="font-serif text-2xl font-bold">It&apos;s here!</p>
      </div>
    )
  }
  return (
    <div className="shrink-0 rounded-2xl bg-black/20 px-6 py-5 text-center ring-1 ring-white/20 backdrop-blur-sm md:min-w-44">
      <p className="font-serif text-5xl font-bold leading-none tabular-nums">{year}</p>
      <p className="mt-2 text-sm font-medium uppercase tracking-wider text-white/80">
        {timing.kind === 'past' ? 'Memories' : 'In the works'}
      </p>
    </div>
  )
}

function NoReunionYet({ canManage }: { canManage: boolean }) {
  return (
    <section className="relative overflow-hidden rounded-3xl bg-hero p-8 text-white shadow-lift sm:p-10 animate-rise">
      <div className="pointer-events-none absolute inset-0 bg-dots opacity-50" />
      <div className="relative max-w-xl">
        <PartyPopper className="h-10 w-10" aria-hidden />
        <h2 className="mt-4 text-3xl font-bold">
          {canManage ? 'Plan the first reunion' : 'A reunion is on its way'}
        </h2>
        <p className="mt-2 text-white/85">
          {canManage
            ? 'Start with a name. HomeKin walks you through interest, dates, events, signups and money from there.'
            : 'Your committee is setting things up. You’ll see it here the moment it’s ready.'}
        </p>
        {canManage && (
          <Button asChild size="lg" className="mt-6 bg-white text-primary hover:bg-white/90">
            <Link href="/reunion/new">
              <Plus className="h-4 w-4" />
              Create a reunion
            </Link>
          </Button>
        )}
      </div>
    </section>
  )
}

function ReunionCard({
  reunion,
  timing,
  unread,
  canManage,
}: {
  reunion: Reunion
  timing: ReunionTiming
  unread?: { chat: number; announcements: number }
  canManage: boolean
}) {
  const dates = formatDateRange(reunion.start_date, reunion.end_date)
  return (
    <Card className="group relative flex flex-col overflow-hidden card-hover">
      <div className="h-1.5 bg-hero" aria-hidden />
      <CardContent className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-2">
          <Link href={`/reunion/${reunion.id}`} className="after:absolute after:inset-0">
            <h3 className="text-lg font-semibold leading-snug">{reunion.name}</h3>
          </Link>
          <div className="flex shrink-0 items-center gap-1.5">
            <UnreadBadge counts={unread} />
            <Badge variant="secondary">{reunion.year}</Badge>
          </div>
        </div>
        {dates && <p className="mt-1 text-sm text-muted-foreground">{dates}</p>}
        {reunion.description && (
          <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{reunion.description}</p>
        )}
        <div className="mt-auto flex items-center justify-between pt-4">
          <span className="text-xs font-medium text-muted-foreground">
            {timing.kind === 'upcoming'
              ? `${timing.days} days to go`
              : timing.kind === 'happening'
                ? 'Happening now'
                : timing.kind === 'past'
                  ? 'Wrapped up'
                  : 'Being planned'}
          </span>
          {/* Above the card's stretched link, so these stay their own targets. */}
          <div className="relative z-10 flex items-center gap-1">
            <IconLink href={`/reunion/${reunion.id}/events`} label="Events" icon={Calendar} />
            <IconLink href={`/reunion/${reunion.id}/photos`} label="Photos" icon={Camera} />
            {canManage && <IconLink href={`/reunion/${reunion.id}/manage`} label="Manage" icon={Settings} />}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function IconLink({
  href,
  label,
  icon: Icon,
}: {
  href: string
  label: string
  icon: React.ComponentType<{ className?: string }>
}) {
  return (
    <Link
      href={href}
      title={label}
      className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Icon className="h-4 w-4" />
      <span className="sr-only">{label}</span>
    </Link>
  )
}

function Shortcut({
  href,
  icon: Icon,
  tint,
  title,
  text,
}: {
  href: string
  icon: React.ComponentType<{ className?: string }>
  tint: 'clay' | 'sage' | 'teal' | 'plum'
  title: string
  text: string
}) {
  return (
    <Link
      href={href}
      className="group flex flex-col gap-3 rounded-2xl border border-border/70 bg-card p-4 shadow-card card-hover"
    >
      <span
        className="flex h-11 w-11 items-center justify-center rounded-xl"
        style={{
          backgroundColor: `hsl(var(--tree-tint-${tint}))`,
          color: `hsl(var(--tree-tint-${tint}-ink))`,
        }}
      >
        <Icon className="h-5 w-5" />
      </span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-sm text-muted-foreground">{text}</span>
      </span>
    </Link>
  )
}

/** Shows how much a member has not read in a reunion, or nothing at all. */
function UnreadBadge({ counts }: { counts?: { chat: number; announcements: number } }) {
  const total = (counts?.chat ?? 0) + (counts?.announcements ?? 0)
  if (total === 0) return null

  const parts = [
    counts?.chat ? `${counts.chat} message${counts.chat === 1 ? '' : 's'}` : null,
    counts?.announcements
      ? `${counts.announcements} announcement${counts.announcements === 1 ? '' : 's'}`
      : null,
  ].filter(Boolean)

  return (
    <Badge className="bg-danger text-white hover:bg-danger" title={`Unread: ${parts.join(', ')}`}>
      {total > 99 ? '99+' : total} new
    </Badge>
  )
}
