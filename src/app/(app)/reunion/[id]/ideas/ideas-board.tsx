'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  CalendarCheck,
  CalendarPlus,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  ListChecks,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Send,
  ThumbsUp,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react'
import {
  CATEGORY_LABEL,
  DEFAULT_WINNER_COUNT,
  IDEA_CATEGORIES,
  IDEA_VOTERS,
  MAX_WINNER_COUNT,
  NO_FILTER,
  PRICE_LEVELS,
  VOTERS_LABEL,
  canVote,
  filterIdeas,
  finalizedIdeas,
  priceLabel,
  winnersToFinalize,
  type IdeaCategory,
  type IdeaFilter,
  type IdeaVoters,
  type RankedIdea,
  type VoterSummary,
  type VotingStatus,
} from '@/lib/event-ideas'
import {
  addIdea,
  finalizeWinners,
  removeIdea,
  sendIdeasForVoting,
  setIdeaFinalized,
  setIdeaVoting,
  toggleIdeaVote,
  updateIdea,
  type VotingSettings,
} from '@/lib/actions/ideas'
import type { ActionState } from '@/lib/action-state'

const SELECT_CLASS =
  'flex h-9 w-full rounded-xl border border-input bg-card px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

function formatWhen(iso: string, withZone = false): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(withZone ? { timeZoneName: 'short' as const } : {}),
  })
}

/** An ISO timestamp as the value a datetime-local input wants, in local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function IdeasBoard({
  reunionId,
  ideas,
  myVotes,
  canManage,
  voting,
  voters,
  winnerCount,
  voterList,
}: {
  reunionId: string
  ideas: RankedIdea[]
  myVotes: string[]
  canManage: boolean
  voting: VotingStatus
  voters: IdeaVoters
  winnerCount: number
  /** Null for anyone but the committee, and before voting opens. */
  voterList: VoterSummary | null
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [feedback, setFeedback] = useState<ActionState | null>(null)
  const [filter, setFilter] = useState<IdeaFilter>(NO_FILTER)
  const [adding, setAdding] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)

  const mine = new Set(myVotes)
  const winners = ideas.filter((i) => i.isWinner)
  const toFinalize = winnersToFinalize(ideas)
  const finalized = finalizedIdeas(ideas)
  const shown = filterIdeas(ideas, filter)
  const mayVote = canVote(voting, voters, canManage)

  /** Runs an action; `quiet` keeps a plain success off the page (votes, toggles). */
  function run(
    action: () => Promise<ActionState>,
    { onDone, id, quiet = false }: { onDone?: () => void; id?: string; quiet?: boolean } = {}
  ) {
    setFeedback(null)
    setPendingId(id ?? null)
    startTransition(async () => {
      const result = await action()
      setPendingId(null)
      if (result.status === 'error' || result.status === 'warning' || (!quiet && result.message)) {
        setFeedback(result)
      }
      if (result.status === 'error') return
      onDone?.()
      router.refresh()
    })
  }

  return (
    <div className="space-y-6">
      <VotingPanel
        voting={voting}
        voters={voters}
        canManage={canManage}
        winnerCount={winnerCount}
        ideaCount={ideas.length}
        isPending={isPending}
        onSave={(settings) => run(() => setIdeaVoting(reunionId, settings))}
        onSend={(settings, closesLabel) => {
          const who = settings.voters === 'everyone' ? 'everyone in the family' : 'the committee'
          if (confirm(`Send the list to ${who} and open voting? They'll get an email.`)) {
            run(() => sendIdeasForVoting(reunionId, settings, closesLabel))
          }
        }}
      />

      {feedback && (
        <p
          role={feedback.status === 'success' ? 'status' : 'alert'}
          className={
            feedback.status === 'error'
              ? 'rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive'
              : feedback.status === 'warning'
                ? 'rounded-md border border-amber-400/50 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200'
                : 'rounded-md border border-primary/30 bg-primary/5 p-3 text-sm'
          }
        >
          {feedback.message}
        </p>
      )}

      {finalized.length > 0 && (
        <Card className="border-emerald-500/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <ListChecks className="h-4 w-4 text-emerald-600" />
              Finalized
            </CardTitle>
            <CardDescription>
              {canManage
                ? 'The activities that will happen. Add the date, time and cost to put each one on the agenda.'
                : 'The activities the committee has chosen. Dates and times go on the agenda as they are set.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {finalized.map((idea) => (
              <div
                key={idea.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5"
              >
                <span className="min-w-0 text-sm">
                  <span className="font-medium">{idea.title}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {CATEGORY_LABEL[idea.category]} · {priceLabel(idea.price_level)}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  <AgendaAction reunionId={reunionId} idea={idea} canManage={canManage} />
                  {canManage && !idea.promoted_sub_event_id && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isPending}
                      aria-label={`Take ${idea.title} off the finalized list`}
                      onClick={() =>
                        run(() => setIdeaFinalized(idea.id, reunionId, false), { id: idea.id, quiet: true })
                      }
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {voting.state !== 'not_sent' && winners.length > 0 && (
        <Card className="border-primary/30">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Trophy className="h-4 w-4 text-primary" />
              {voting.open ? 'Leading so far' : 'Winners'}
            </CardTitle>
            <CardDescription>
              The top {winnerCount} by votes{winners.length > winnerCount ? ', with ties' : ''}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {winners.map((idea) => (
              <div
                key={idea.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5"
              >
                <span className="min-w-0 text-sm">
                  <span className="mr-2 tabular-nums text-muted-foreground">#{idea.rank}</span>
                  <span className="font-medium">{idea.title}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {idea.votes} {idea.votes === 1 ? 'vote' : 'votes'}
                  </span>
                </span>
                {idea.finalized_at && (
                  <Badge variant="secondary" className="text-[11px]">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    Finalized
                  </Badge>
                )}
              </div>
            ))}
            {canManage && toFinalize.length > 0 && (
              <div className="pt-1">
                <Button
                  size="sm"
                  disabled={isPending}
                  onClick={() => run(() => finalizeWinners(reunionId))}
                >
                  <ListChecks className="h-3.5 w-3.5" />
                  Move {toFinalize.length === 1 ? 'the winner' : `${toFinalize.length} winners`} to the
                  finalized list
                </Button>
                {voting.open && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Voting is still open, so the leaders may change.
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {voterList && <VoterList list={voterList} votingOpen={voting.open} />}

      {canManage && (
        <div>
          {adding ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg">Add an idea</CardTitle>
              </CardHeader>
              <CardContent>
                <IdeaForm
                  submitLabel="Add idea"
                  isPending={isPending}
                  onCancel={() => setAdding(false)}
                  onSubmit={(data) =>
                    run(() => addIdea(reunionId, data), { onDone: () => setAdding(false), quiet: true })
                  }
                />
              </CardContent>
            </Card>
          ) : (
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" />
              Add an idea
            </Button>
          )}
        </div>
      )}

      <section>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="filter-category" className="text-xs">
              Category
            </Label>
            <select
              id="filter-category"
              className={SELECT_CLASS}
              value={filter.category}
              onChange={(e) =>
                setFilter({ ...filter, category: e.target.value as IdeaCategory | 'all' })
              }
            >
              <option value="all">All categories</option>
              {IDEA_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="filter-price" className="text-xs">
              Price
            </Label>
            <select
              id="filter-price"
              className={SELECT_CLASS}
              value={filter.maxPrice ?? ''}
              onChange={(e) =>
                setFilter({
                  ...filter,
                  maxPrice: e.target.value === '' ? null : Number(e.target.value),
                })
              }
            >
              <option value="">Any price</option>
              {PRICE_LEVELS.map((p) => (
                <option key={p} value={p}>
                  {p === 0 ? 'Free only' : `${priceLabel(p)} or less`}
                </option>
              ))}
            </select>
          </div>
          <p className="pb-2 text-xs text-muted-foreground">
            {shown.length} of {ideas.length} {ideas.length === 1 ? 'idea' : 'ideas'}
          </p>
        </div>

        {ideas.length === 0 ? (
          <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
            {canManage
              ? 'No ideas yet. Add the first few things the family could do, then send the list out for voting.'
              : 'No ideas yet. The committee will add some and send them out for voting.'}
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            No ideas match these filters.
          </div>
        ) : (
          <div className="space-y-3">
            {shown.map((idea) =>
              editingId === idea.id ? (
                <Card key={idea.id}>
                  <CardContent className="pt-5">
                    <IdeaForm
                      idea={idea}
                      submitLabel="Save"
                      isPending={isPending}
                      onCancel={() => setEditingId(null)}
                      onSubmit={(data) =>
                        run(() => updateIdea(idea.id, reunionId, data), {
                          onDone: () => setEditingId(null),
                          quiet: true,
                        })
                      }
                    />
                  </CardContent>
                </Card>
              ) : (
                <IdeaCard
                  key={idea.id}
                  reunionId={reunionId}
                  idea={idea}
                  voted={mine.has(idea.id)}
                  showVotes={voting.state !== 'not_sent'}
                  mayVote={mayVote}
                  canManage={canManage}
                  busy={isPending && pendingId === idea.id}
                  disabled={isPending}
                  onVote={() =>
                    run(() => toggleIdeaVote(idea.id, reunionId), { id: idea.id, quiet: true })
                  }
                  onFinalize={(on) =>
                    run(() => setIdeaFinalized(idea.id, reunionId, on), { id: idea.id, quiet: true })
                  }
                  onEdit={() => setEditingId(idea.id)}
                  onRemove={() => {
                    if (confirm(`Remove “${idea.title}” and its votes?`)) {
                      run(() => removeIdea(idea.id, reunionId), { id: idea.id, quiet: true })
                    }
                  }}
                />
              )
            )}
          </div>
        )}
      </section>
    </div>
  )
}

/** Who voted, for what, and who has not. Only the committee is given one. */
function VoterList({ list, votingOpen }: { list: VoterSummary; votingOpen: boolean }) {
  const { voted, notVoted, withoutLogin } = list
  return (
    <details className="group rounded-xl border bg-card shadow">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-5 py-3 [&::-webkit-details-marker]:hidden">
        <Users className="h-4 w-4 text-primary" aria-hidden />
        <span className="font-semibold">Who voted</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {voted.length} of {voted.length + notVoted.length}
        </span>
        <ChevronRight
          className="ml-auto h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90"
          aria-hidden
        />
      </summary>
      <div className="space-y-4 border-t px-5 py-4 text-sm">
        <p className="text-xs text-muted-foreground">Only the committee can see this list.</p>
        {voted.length === 0 ? (
          <p className="text-muted-foreground">Nobody has voted yet.</p>
        ) : (
          <ul className="space-y-2">
            {voted.map((person) => (
              <li key={person.id}>
                <span className="font-medium">{person.name}</span>
                <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                  {person.picks.length} {person.picks.length === 1 ? 'vote' : 'votes'}
                </span>
                <p className="text-muted-foreground">{person.picks.join(', ')}</p>
              </li>
            ))}
          </ul>
        )}
        {notVoted.length > 0 && (
          <div>
            <p className="font-medium">
              {votingOpen ? 'Not voted yet' : 'Did not vote'} ({notVoted.length})
            </p>
            <p className="text-muted-foreground">{notVoted.map((p) => p.name).join(', ')}</p>
          </div>
        )}
        {withoutLogin > 0 && (
          <p className="text-xs text-muted-foreground">
            {`${withoutLogin} more ${withoutLogin === 1 ? 'person has' : 'people have'} no HomeKin login, so they can’t vote${votingOpen ? ' until they sign up' : ''}.`}
          </p>
        )}
      </div>
    </details>
  )
}

function VotingPanel({
  voting,
  voters,
  canManage,
  winnerCount,
  ideaCount,
  isPending,
  onSave,
  onSend,
}: {
  voting: VotingStatus
  voters: IdeaVoters
  canManage: boolean
  winnerCount: number
  ideaCount: number
  isPending: boolean
  onSave: (settings: VotingSettings) => void
  onSend: (settings: VotingSettings, closesLabel: string | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const current = voting.state === 'closed' ? voting.closedAt : voting.closesAt
  const [closesAt, setClosesAt] = useState('')
  const [count, setCount] = useState(String(winnerCount))
  const [who, setWho] = useState<IdeaVoters>(voters)

  function settings(): VotingSettings {
    return {
      closesAt: closesAt ? new Date(closesAt).toISOString() : null,
      winnerCount: Number(count) || DEFAULT_WINNER_COUNT,
      voters: who,
    }
  }

  function openForm() {
    // Read the stored time in this browser's own time zone only once the form
    // opens, so the server render has nothing to disagree with.
    setClosesAt(toLocalInput(current))
    setCount(String(winnerCount))
    setWho(voters)
    setEditing(true)
  }

  const sending = voting.state === 'not_sent'
  const whoVotes = voters === 'everyone' ? 'The whole family votes.' : 'Only the committee votes.'

  return (
    <div className="rounded-lg border bg-muted/30 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          {voting.state === 'not_sent' ? (
            canManage ? (
              <>
                <span className="font-medium">Gathering ideas.</span> When the list is ready, send
                it out for voting.
              </>
            ) : (
              'The committee is still gathering ideas. Voting opens when they send the list out.'
            )
          ) : voting.state === 'open' ? (
            <>
              {voting.closesAt ? (
                <>
                  Voting is open until{' '}
                  <time suppressHydrationWarning className="font-medium">
                    {formatWhen(voting.closesAt)}
                  </time>
                  .
                </>
              ) : (
                'Voting is open. No closing date has been set yet.'
              )}{' '}
              <span className="text-muted-foreground">{whoVotes}</span>
            </>
          ) : (
            <>
              Voting closed on{' '}
              <time suppressHydrationWarning className="font-medium">
                {formatWhen(voting.closedAt)}
              </time>
              .
            </>
          )}
        </p>
        {canManage && !editing && voting.state === 'open' && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isPending}
            onClick={() => {
              if (confirm('Close voting now? The current leaders become the winners.')) {
                onSave({ closesAt: new Date().toISOString(), winnerCount, voters })
              }
            }}
          >
            <Lock className="h-3.5 w-3.5" />
            Close voting now
          </Button>
        )}
        {canManage && !editing && (
          <Button
            variant={sending ? 'default' : 'ghost'}
            size="sm"
            onClick={openForm}
            disabled={sending && ideaCount === 0}
          >
            {sending ? <Send className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
            {sending ? 'Send for voting' : 'Voting settings'}
          </Button>
        )}
      </div>

      {canManage && editing && (
        <form
          className="mt-3 space-y-3 border-t pt-3"
          onSubmit={(e) => {
            e.preventDefault()
            const s = settings()
            if (sending) onSend(s, s.closesAt ? formatWhen(s.closesAt, true) : null)
            else onSave(s)
            setEditing(false)
          }}
        >
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium">Who votes</legend>
            <div className="flex flex-wrap gap-4">
              {IDEA_VOTERS.map((v) => (
                <label key={v} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="voters"
                    value={v}
                    checked={who === v}
                    disabled={!sending}
                    onChange={() => setWho(v)}
                  />
                  {VOTERS_LABEL[v]}
                </label>
              ))}
            </div>
            {!sending && (
              <p className="text-xs text-muted-foreground">Fixed once the list has been sent.</p>
            )}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <div className="space-y-1">
              <Label htmlFor="closes-at" className="text-xs">
                Voting closes
              </Label>
              <Input
                id="closes-at"
                type="datetime-local"
                value={closesAt}
                onChange={(e) => setClosesAt(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Leave empty to keep voting open.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="winner-count" className="text-xs">
                Winners
              </Label>
              <Input
                id="winner-count"
                type="number"
                min={1}
                max={MAX_WINNER_COUNT}
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="w-24"
              />
            </div>
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={isPending}>
              {sending && <Send className="h-3.5 w-3.5" />}
              {sending ? 'Send for voting' : 'Save'}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
          {sending && (
            <p className="text-xs text-muted-foreground">
              Everyone who votes gets an email with a link to this page
              {who === 'everyone' ? ', and a notice goes up on the reunion page' : ''}.
            </p>
          )}
        </form>
      )}
    </div>
  )
}

function AgendaAction({
  reunionId,
  idea,
  canManage,
}: {
  reunionId: string
  idea: RankedIdea
  canManage: boolean
}) {
  if (idea.promoted_sub_event_id) {
    return (
      <Link
        href={`/reunion/${reunionId}/events/${idea.promoted_sub_event_id}`}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        <CalendarCheck className="h-3.5 w-3.5" />
        On the agenda
      </Link>
    )
  }
  if (!canManage) return null
  return (
    <Button variant="outline" size="sm" asChild>
      <Link href={`/reunion/${reunionId}/events/new?idea=${idea.id}`}>
        <CalendarPlus className="h-3.5 w-3.5" />
        Add details
      </Link>
    </Button>
  )
}

function IdeaCard({
  reunionId,
  idea,
  voted,
  showVotes,
  mayVote,
  canManage,
  busy,
  disabled,
  onVote,
  onFinalize,
  onEdit,
  onRemove,
}: {
  reunionId: string
  idea: RankedIdea
  voted: boolean
  showVotes: boolean
  mayVote: boolean
  canManage: boolean
  busy: boolean
  disabled: boolean
  onVote: () => void
  onFinalize: (on: boolean) => void
  onEdit: () => void
  onRemove: () => void
}) {
  return (
    <div className={`rounded-lg border p-3 ${idea.isWinner && showVotes ? 'border-primary/40 bg-primary/5' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{idea.title}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[11px]">
              {CATEGORY_LABEL[idea.category]}
            </Badge>
            <Badge variant="outline" className="text-[11px]">
              {priceLabel(idea.price_level)}
            </Badge>
            {idea.finalized_at && (
              <Badge variant="secondary" className="text-[11px]">
                <CheckCircle2 className="mr-1 h-3 w-3" />
                Finalized
              </Badge>
            )}
          </div>
        </div>

        {showVotes && (
          <Button
            variant={voted ? 'default' : 'outline'}
            size="sm"
            disabled={!mayVote || disabled}
            onClick={onVote}
            aria-pressed={voted}
            aria-label={`${voted ? 'Take back your vote for' : 'Vote for'} ${idea.title}`}
            className="shrink-0 tabular-nums"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ThumbsUp className="h-3.5 w-3.5" />}
            {idea.votes}
          </Button>
        )}
      </div>

      {idea.description && <p className="mt-2 text-sm text-muted-foreground">{idea.description}</p>}

      {(idea.location_name || idea.url) && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {idea.location_name && (
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {idea.location_name}
            </span>
          )}
          {idea.url && (
            <a
              href={idea.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              {new URL(idea.url).hostname.replace(/^www\./, '')}
            </a>
          )}
        </div>
      )}

      {(canManage || idea.promoted_sub_event_id) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2">
          {idea.promoted_sub_event_id && (
            <AgendaAction reunionId={reunionId} idea={idea} canManage={canManage} />
          )}
          {canManage && (
            <>
              {!idea.promoted_sub_event_id && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onFinalize(!idea.finalized_at)}
                  disabled={disabled}
                  aria-pressed={Boolean(idea.finalized_at)}
                >
                  <ListChecks className="h-3.5 w-3.5" />
                  {idea.finalized_at ? 'Take off finalized list' : 'Add to finalized list'}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={onEdit} disabled={disabled}>
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={onRemove}
                disabled={disabled}
                className="text-destructive hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function IdeaForm({
  idea,
  submitLabel,
  isPending,
  onSubmit,
  onCancel,
}: {
  idea?: RankedIdea
  submitLabel: string
  isPending: boolean
  onSubmit: (data: FormData) => void
  onCancel: () => void
}) {
  const key = idea?.id ?? 'new'
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(new FormData(e.currentTarget))
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`title-${key}`}>Idea *</Label>
        <Input
          id={`title-${key}`}
          name="title"
          required
          maxLength={120}
          defaultValue={idea?.title}
          placeholder="Morning hike at the lake"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`category-${key}`}>Category</Label>
          <select
            id={`category-${key}`}
            name="category"
            className={SELECT_CLASS}
            defaultValue={idea?.category ?? 'outdoor'}
          >
            {IDEA_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`price-${key}`}>Price</Label>
          <select
            id={`price-${key}`}
            name="price_level"
            className={SELECT_CLASS}
            defaultValue={String(idea?.price_level ?? 0)}
          >
            {PRICE_LEVELS.map((p) => (
              <option key={p} value={p}>
                {priceLabel(p)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`description-${key}`}>Description</Label>
        <Textarea
          id={`description-${key}`}
          name="description"
          rows={2}
          maxLength={2000}
          defaultValue={idea?.description ?? ''}
          placeholder="What it is and who it suits"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`location-${key}`}>Where</Label>
          <Input
            id={`location-${key}`}
            name="location_name"
            defaultValue={idea?.location_name ?? ''}
            placeholder="Lake Lure"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`url-${key}`}>Link</Label>
          <Input
            id={`url-${key}`}
            name="url"
            defaultValue={idea?.url ?? ''}
            placeholder="https://"
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={isPending}>
          {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
