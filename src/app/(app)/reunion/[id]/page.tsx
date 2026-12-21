import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  ArrowRight,
  Pin,
  Trash2,
  Calendar,
  CheckCircle2,
  Circle,
  Lightbulb,
  MapPin,
  Megaphone,
  PartyPopper,
} from 'lucide-react'
import { canVote, isIdeaVoters, votingStatus } from '@/lib/event-ideas'
import { nextSetupStep, setupSteps, type SetupStep, type SetupStepId } from '@/lib/reunion-setup'
import { reunionSections, sectionHref, type ReunionSection } from '@/lib/reunion-nav'
import { cn } from '@/lib/utils'
import { summarizeBalances } from '@/lib/balance-summary'
import { loadBalances } from '@/lib/ledger'
import { formatDateRange, hubHero } from '@/lib/reunion-hub'
import { reunionTiming, todayIso } from '@/lib/countdown'
import {
  REUNION_PHASES,
  nextPhase,
  phaseCopy,
  phaseIndex,
  type ReunionPhase,
} from '@/lib/reunion-phase'
import { setReunionPhase } from '@/lib/actions/reunions'
import { deleteAnnouncement } from '@/lib/actions/announcements'
import { ActionButton } from '@/components/action-button'
import { AnnouncementForm } from './announcement-form'
import { getUnreadCounts } from '@/lib/actions/chat'
import { recordChannelRead } from '@/lib/read-receipts'

interface ReunionPageProps {
  params: Promise<{ id: string }>
}

export default async function ReunionPage({ params }: ReunionPageProps) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: member } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()
  if (!member) redirect('/login')

  const { data: reunion } = await supabase
    .from('reunions')
    .select('*')
    .eq('id', id)
    .single()
  if (!reunion) notFound()

  // Announcements — pinned first, then newest
  const { data: announcements } = await supabase
    .from('announcements')
    .select('*, author:created_by(id, name, photo_url)')
    .eq('reunion_id', id)
    .order('pinned', { ascending: false })
    .order('created_at', { ascending: false })

  // Counts for quick stats
  const { count: eventCount } = await supabase
    .from('sub_events')
    .select('*', { count: 'exact', head: true })
    .eq('reunion_id', id)

  const { count: photoCount } = await supabase
    .from('photos')
    .select('*', { count: 'exact', head: true })
    .eq('reunion_id', id)

  const { count: surveyCount } = await supabase
    .from('surveys')
    .select('*', { count: 'exact', head: true })
    .eq('reunion_id', id)

  // Announcements email the whole directory, so show the author how many people
  // that is before they hit Post.
  const { count: memberCount } = await supabase
    .from('members')
    .select('*', { count: 'exact', head: true })

  const canManage = isCommitteeRole(member.role)

  // Activity ideas (045/046): for the committee's setup checklist and for the
  // "voting is open" notice.
  const { data: ideaRows } = await supabase
    .from('reunion_ideas')
    .select('finalized_at, promoted_sub_event_id')
    .eq('reunion_id', id)
  const ideaList = (ideaRows ?? []) as { finalized_at: string | null; promoted_sub_event_id: string | null }[]
  const voting = votingStatus({
    openedAt: reunion.ideas_voting_opened_at ?? null,
    closesAt: reunion.ideas_voting_closes_at ?? null,
  })
  const ideaVoters = isIdeaVoters(reunion.ideas_voters) ? reunion.ideas_voters : 'everyone'
  const showVoteNotice = canVote(voting, ideaVoters, canManage)
  const setup = canManage
    ? setupSteps({
        startDate: reunion.start_date,
        endDate: reunion.end_date,
        locationName: reunion.location_name,
        ideaCount: ideaList.length,
        votingOpenedAt: reunion.ideas_voting_opened_at ?? null,
        votingClosesAt: reunion.ideas_voting_closes_at ?? null,
        finalizedCount: ideaList.filter((i) => i.finalized_at).length,
        finalizedOnAgenda: ideaList.filter((i) => i.finalized_at && i.promoted_sub_event_id).length,
        eventCount: eventCount ?? 0,
        agendaPublishedAt: reunion.agenda_published_at ?? null,
      })
    : []
  const setupNext = nextSetupStep(setup)

  const unread = (await getUnreadCounts())[id]
  const unreadChat = unread?.chat ?? 0
  const unreadPosts = unread?.announcements ?? 0

  // Opening the reunion page counts as having seen its announcements. The chat
  // is marked read separately, when the chat itself is opened.
  if (unreadPosts > 0) {
    await recordChannelRead({
      memberId: member.id,
      familyId: reunion.family_id,
      reunionId: id,
      channel: 'announcements',
    })
  }

  // What they still owe, for the hero. Their own rows, so RLS is no obstacle.
  const myBalances = await loadBalances(supabase, { reunionId: id, memberId: member.id })

  const phase = reunion.status as ReunionPhase
  const { outstanding } = summarizeBalances(myBalances)
  const hero = hubHero({
    phase,
    canManage,
    outstanding,
  })
  const next = nextPhase(phase)
  const dates = formatDateRange(reunion.start_date, reunion.end_date)
  const timing = reunionTiming(reunion, todayIso())
  const stage = phaseIndex(phase)

  // Two groups rather than one grid of thirteen: what the family comes here for,
  // and the tools the committee plans with. Same list, same names, as the
  // reunion's tab row and bottom bar (lib/reunion-nav.ts); only the counts are
  // added here.
  const counts: Record<string, number | null> = {
    events: eventCount,
    photos: photoCount,
    surveys: surveyCount,
  }
  const tiles: Tile[] = reunionSections(canManage)
    .filter((s) => s.path !== '')
    .map((s) => ({
      ...s,
      label: s.path in counts ? `${s.label} (${counts[s.path] ?? 0})` : s.label,
      badge: s.path === 'chat' ? unreadChat : undefined,
    }))
  const familyTiles = tiles.filter((t) => t.group === 'family')
  const planningTiles = tiles.filter((t) => t.group === 'planning')

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      {/* Reunion banner — when and where come first, because that is the first
          thing anyone asks about a reunion; how close it is comes with them. */}
      <section className="relative mb-6 overflow-hidden rounded-3xl bg-hero p-6 text-white shadow-lift sm:p-8 animate-rise">
        <div className="pointer-events-none absolute inset-0 bg-dots opacity-50 [mask-image:linear-gradient(to_left,black,transparent_75%)]" aria-hidden />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-3xl font-bold leading-tight sm:text-4xl">{reunion.name}</h1>
            {(dates || reunion.location_name) && (
              <p className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-white/85">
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
              </p>
            )}
            {reunion.description && (
              <p className="mt-3 max-w-2xl text-white/85">{reunion.description}</p>
            )}
          </div>
          {timing.kind === 'upcoming' && (
            <div className="shrink-0 self-start rounded-2xl bg-black/20 px-5 py-4 text-center ring-1 ring-white/20 backdrop-blur-sm sm:self-auto">
              <p className="font-serif text-5xl font-bold leading-none tabular-nums">{timing.days}</p>
              <p className="mt-1.5 text-xs font-semibold uppercase tracking-wider text-white/80">
                {timing.days === 1 ? 'day to go' : 'days to go'}
              </p>
            </div>
          )}
          {timing.kind === 'happening' && (
            <div className="flex shrink-0 items-center gap-2 self-start rounded-2xl bg-black/20 px-5 py-4 ring-1 ring-white/20 sm:self-auto">
              <PartyPopper className="h-6 w-6" aria-hidden />
              <span className="font-serif text-xl font-bold">It&apos;s here!</span>
            </div>
          )}
        </div>
      </section>

      {/* Hero: the one thing this person is most likely here to do. */}
      <Card className="mb-8 border-primary/20">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge className="bg-primary/10 text-primary hover:bg-primary/10">{hero.phaseLabel}</Badge>
            <span className="text-xs text-muted-foreground">
              Stage {stage + 1} of {REUNION_PHASES.length}
            </span>
          </div>
          {/* Where the reunion is on its way, at a glance. */}
          <div className="mt-3 flex gap-1.5" aria-hidden>
            {REUNION_PHASES.map((p, i) => (
              <span
                key={p}
                className={cn(
                  'h-1.5 flex-1 rounded-full',
                  i < stage ? 'bg-primary' : i === stage ? 'bg-gradient-to-r from-primary to-gold' : 'bg-primary/12'
                )}
              />
            ))}
          </div>
          <p className="mt-4 text-lg font-semibold leading-snug">{hero.summary}</p>
          {(hero.primary || hero.secondary) && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {hero.primary && (
                <Button asChild size="lg">
                  <Link href={hubHref(id, hero.primary.path)}>
                    {hero.primary.label}
                    <ArrowRight className="ml-1.5 h-4 w-4" />
                  </Link>
                </Button>
              )}
              {hero.secondary && (
                <Button asChild variant="outline">
                  <Link href={hubHref(id, hero.secondary.path)}>{hero.secondary.label}</Link>
                </Button>
              )}
            </div>
          )}
          {canManage && next && (
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3 text-sm text-muted-foreground">
              <span>Ready for the next stage?</span>
              <ActionButton
                action={setReunionPhase.bind(null, id, next)}
                label={`Move to ${phaseCopy(next).label}`}
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-primary"
                confirm={`Move this reunion to “${phaseCopy(next).label}”? The family will see: ${phaseCopy(next).memberSummary} You can change it back from Manage.`}
              >
                Move to {phaseCopy(next).label}
                <ArrowRight className="ml-1 h-3.5 w-3.5" />
              </ActionButton>
            </div>
          )}
        </CardContent>
      </Card>

      {showVoteNotice && (
        <Link
          href={`/reunion/${id}/ideas`}
          className="mb-6 flex items-center gap-3 rounded-2xl border border-primary/30 bg-primary/5 p-4 transition-colors hover:bg-primary/10"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Lightbulb className="h-4 w-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Voting is open on activity ideas</span>
            <span className="block text-sm text-muted-foreground">
              Pick the things you&apos;d come to. The most popular go on the agenda.
            </span>
          </span>
          <ArrowRight className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        </Link>
      )}

      {canManage && setup.length > 0 && (
        <SetupChecklist reunionId={id} steps={setup} nextId={setupNext?.id ?? null} />
      )}

      <TileGroup reunionId={id} title="Your reunion" tiles={familyTiles} />
      <TileGroup
        reunionId={id}
        title={canManage ? 'Committee tools' : 'Planning'}
        description={canManage ? undefined : 'What the committee is working from.'}
        tiles={planningTiles}
        muted
      />

      {/* Post announcement form (committee/admin) */}
      {/* Closed until wanted: it is one of the rarer things done here, and open it
          pushed the announcements themselves below the fold. */}
      {canManage && (
        <details className="group mb-6 rounded-2xl border border-border/70 bg-card shadow-card">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-5 py-3 font-medium [&::-webkit-details-marker]:hidden">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Megaphone className="h-4 w-4" aria-hidden />
            </span>
            Post an announcement
            <ArrowRight className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
          </summary>
          <div className="border-t border-border/70 px-5 pb-5 pt-4">
            <AnnouncementForm reunionId={id} memberCount={memberCount ?? 0} />
          </div>
        </details>
      )}

      {/* Announcements feed */}
      <div className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold text-lg">
          Announcements
          {unreadPosts > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[10px] font-medium text-white">
              {unreadPosts} new
            </span>
          )}
        </h2>
        {(!announcements || announcements.length === 0) ? (
          <div className="rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center text-muted-foreground">
            <Megaphone className="mx-auto mb-3 h-8 w-8 text-muted-foreground/50" aria-hidden />
            <p>No announcements yet.</p>
            {canManage && (
              <p className="mt-1 text-sm">Post one above to keep everyone updated.</p>
            )}
          </div>
        ) : (
          announcements.map((a) => (
            <Card key={a.id} className={a.pinned ? 'border-gold/40 bg-gold-surface/60' : ''}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {a.pinned && (
                        <Pin className="h-3.5 w-3.5 text-primary shrink-0" />
                      )}
                      <h3 className="font-semibold">{a.title}</h3>
                    </div>
                    <p className="mt-2 text-sm whitespace-pre-wrap leading-relaxed">{a.body}</p>
                    <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{(a as { author?: { name?: string } | null }).author?.name ?? 'Committee'}</span>
                      <span>·</span>
                      <span>{new Date(a.created_at).toLocaleDateString()}</span>
                    </div>
                  </div>
                  {canManage && (
                    <ActionButton
                      action={deleteAnnouncement.bind(null, a.id, id)}
                      label={`Delete announcement: ${a.title}`}
                      size="icon"
                      className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                      confirm="Delete this announcement? It cannot unsend an email already gone out."
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </ActionButton>
                  )}
                </div>
              </CardContent>
            </Card>
          ))
        )}
      </div>
    </div>
  )
}

type Tile = ReunionSection & { badge?: number }

const hubHref = sectionHref

/**
 * One labelled group of section links. `muted` sets the committee's tools apart
 * from the family's, so nobody has to read every label to find what is theirs.
 */
function TileGroup({
  reunionId,
  title,
  description,
  tiles,
  muted = false,
}: {
  reunionId: string
  title: string
  description?: string
  tiles: Tile[]
  muted?: boolean
}) {
  if (tiles.length === 0) return null
  return (
    <section className="mb-8">
      <h2 className="font-sans text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
        {title}
      </h2>
      {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      {muted ? (
        // The committee's tools: smaller and quieter, so the family's own
        // sections above stay the obvious place to start.
        <div className="mt-3 flex flex-wrap gap-2">
          {tiles.map(({ path, label, icon: Icon }) => (
            <Link
              key={path}
              href={hubHref(reunionId, path)}
              className="flex min-h-11 items-center gap-2 rounded-full border border-border/80 bg-card/70 px-4 text-sm font-medium text-foreground/85 transition-colors hover:border-primary/30 hover:bg-card hover:text-foreground"
            >
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
              {label}
            </Link>
          ))}
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {tiles.map(({ path, label, icon: Icon, badge }, i) => {
            const tint = TILE_TINTS[i % TILE_TINTS.length]
            return (
              <Link
                key={path}
                href={hubHref(reunionId, path)}
                className="relative flex items-center gap-3 rounded-2xl border border-border/70 bg-card p-3.5 shadow-card card-hover sm:p-4"
              >
                <span
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                  style={{
                    backgroundColor: `hsl(var(--tree-tint-${tint}))`,
                    color: `hsl(var(--tree-tint-${tint}-ink))`,
                  }}
                >
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <span className="min-w-0 text-sm font-semibold leading-tight">{label}</span>
                {badge ? (
                  <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-medium text-white shadow">
                    <span className="sr-only">Unread: </span>
                    {badge > 99 ? '99+' : badge}
                  </span>
                ) : null}
              </Link>
            )
          })}
        </div>
      )}
    </section>
  )
}

/** Each section tile gets one of the branch tints, so the grid reads at a glance. */
const TILE_TINTS = ['clay', 'wheat', 'sage', 'teal', 'plum', 'lilac'] as const

/**
 * The committee's setup checklist (lib/reunion-setup.ts): Planning, then
 * Ideas, then the agenda, then sharing. Each step is worked out from what is
 * stored, so it ticks itself; the first one not done is highlighted. Folds
 * away once everything is done so it stops taking room.
 */
function SetupChecklist({
  reunionId,
  steps,
  nextId,
}: {
  reunionId: string
  steps: SetupStep[]
  nextId: SetupStepId | null
}) {
  const doneCount = steps.filter((s) => s.done).length
  const complete = nextId === null
  return (
    <details
      open={!complete}
      className="group mb-8 rounded-2xl border border-border/70 bg-card shadow-card"
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-5 py-3 [&::-webkit-details-marker]:hidden">
        <span className="font-semibold">Setting up this reunion</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {doneCount} of {steps.length} done
        </span>
        <ArrowRight
          className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90"
          aria-hidden
        />
      </summary>
      <ol className="space-y-1 border-t border-border/70 px-3 py-3">
        {steps.map((step, i) => {
          const isNext = step.id === nextId
          return (
            <li key={step.id}>
              <Link
                href={sectionHref(reunionId, step.path)}
                aria-current={isNext ? 'step' : undefined}
                className={cn(
                  'flex items-start gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-muted/60',
                  isNext && 'bg-primary/5 ring-1 ring-primary/25'
                )}
              >
                {step.done ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                ) : (
                  <Circle
                    className={cn('mt-0.5 h-4 w-4 shrink-0', isNext ? 'text-primary' : 'text-muted-foreground/50')}
                    aria-hidden
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block text-sm font-medium',
                      step.done && 'text-muted-foreground line-through decoration-muted-foreground/40'
                    )}
                  >
                    <span className="mr-1.5 tabular-nums text-muted-foreground">{i + 1}.</span>
                    {step.label}
                    <span className="sr-only">{step.done ? ' (done)' : isNext ? ' (next)' : ''}</span>
                  </span>
                  {!step.done && <span className="block text-xs text-muted-foreground">{step.hint}</span>}
                </span>
                {isNext && <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />}
              </Link>
            </li>
          )
        })}
      </ol>
    </details>
  )
}
