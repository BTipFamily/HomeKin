import { isCommitteeRole } from '@/lib/roles'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Button } from '@/components/ui/button'
import { ArrowLeft } from 'lucide-react'
import { phaseCopy, type ReunionPhase } from '@/lib/reunion-phase'
import { PlanningDecisions } from './planning-decisions'

interface PlanningPageProps {
  params: Promise<{ id: string }>
}

export default async function PlanningPage({ params }: PlanningPageProps) {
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

  // Settling the date and the place is the committee's job.
  if (!isCommitteeRole(member.role)) redirect(`/reunion/${id}`)

  const { data: reunion } = await supabase
    .from('reunions')
    .select('id, name, status, start_date, end_date, location_name')
    .eq('id', id)
    .single()
  if (!reunion) notFound()

  const [{ data: shortlist }, { data: voteRows }] = await Promise.all([
    supabase
      .from('reunion_locations')
      .select('*')
      .eq('reunion_id', id)
      .order('created_at'),
    supabase.rpc('location_vote_counts', { p_reunion: id }),
  ])

  const votes = Object.fromEntries(
    ((voteRows ?? []) as { location_id: string; votes: number }[]).map((v) => [
      v.location_id,
      Number(v.votes),
    ])
  )

  const copy = phaseCopy(reunion.status as ReunionPhase)

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Button variant="ghost" size="sm" asChild className="-ml-2 mb-1">
        <Link href={`/reunion/${id}`}>
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          {reunion.name}
        </Link>
      </Button>
      <h1 className="text-2xl font-bold">Planning</h1>
      <p className="mb-6 text-sm text-muted-foreground">{copy.committeeSummary}</p>

      <PlanningDecisions
        reunionId={id}
        shortlist={(shortlist ?? []) as never[]}
        votes={votes}
        currentStartDate={reunion.start_date}
        currentEndDate={reunion.end_date}
        currentLocation={reunion.location_name}
      />
    </div>
  )
}
