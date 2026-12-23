import { isCommitteeRole } from '@/lib/roles'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { RoleBadge } from '@/components/role-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { getInitials } from '@/lib/utils'
import { canViewField } from '@/lib/visibility'
import { formatBirthdayShort } from '@/lib/birthday'
import { buildBranchTintMap, tintFor, type BranchTint } from '@/lib/branch-tint'
import { Search, Plus, Cake, FileSpreadsheet, ImagePlus } from 'lucide-react'
import type { Member, Role } from '@/types/database'

interface DirectoryPageProps {
  searchParams: Promise<{ q?: string; branch?: string; photo?: string }>
}

export default async function DirectoryPage({ searchParams }: DirectoryPageProps) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: currentMember } = await supabase
    .from('members')
    .select('id, role')
    .eq('auth_user_id', user.id)
    .single()

  const params = await searchParams
  const query = params.q || ''
  const branchFilter = params.branch || ''
  const canAdmin = currentMember?.role === 'admin'
  const canManage = isCommitteeRole(currentMember?.role ?? '')
  // Committee only: the people still without a photo, so whoever is filling
  // the gaps can work down a list. Ignored for members — nothing about who has
  // a photo is secret, but it is a to-do list, not something to browse by.
  const missingPhoto = canManage && params.photo === 'missing'

  // Build query
  let membersQuery = supabase.from('members').select('*').order('name')
  if (query) {
    membersQuery = membersQuery.ilike('name', `%${query}%`)
  }
  if (branchFilter) {
    membersQuery = membersQuery.eq('family_branch', branchFilter)
  }
  if (missingPhoto) {
    membersQuery = membersQuery.is('photo_url', null)
  }

  const { data: members } = await membersQuery
  // `.order('name')` sorts by the database's collation, which can put
  // capitalized/accented names out of alphabetical order — re-sort here so
  // the directory always reads A-to-Z regardless of collation.
  members?.sort((a, b) => a.name.localeCompare(b.name))

  // Get unique branches for filter
  const { data: branches } = await supabase
    .from('members')
    .select('family_branch')
    .not('family_branch', 'is', null)
    .order('family_branch')

  const uniqueBranches = [...new Set(branches?.map((b) => b.family_branch).filter(Boolean))]
  // From every branch, not just the filtered page, so a branch keeps the colour
  // it has in the tree whatever is being searched for.
  const branchTints = buildBranchTintMap(uniqueBranches)

  // The size of the job, shown on the toggle whatever else is filtered.
  let missingPhotoCount: number | null = null
  if (canManage) {
    const { count } = await supabase
      .from('members')
      .select('id', { count: 'exact', head: true })
      .is('photo_url', null)
    missingPhotoCount = count ?? 0
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Family Directory</h1>
          <p className="mt-1 text-muted-foreground">
            {members?.length ?? 0} {members?.length === 1 ? 'person' : 'people'}
            {uniqueBranches.length > 1 && ` across ${uniqueBranches.length} branches`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && (
            <Button asChild variant="outline">
              <Link href="/directory/photos">
                <ImagePlus className="mr-1.5 h-4 w-4" />
                Add Photos
              </Link>
            </Button>
          )}
          {canManage && (
            <Button asChild variant="outline">
              <Link href="/directory/import">
                <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                Import from Spreadsheet
              </Link>
            </Button>
          )}
          {canAdmin && (
            <Button asChild>
              <Link href="/admin/members">
                <Plus className="mr-1.5 h-4 w-4" />
                Add Member
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Search & filters */}
      <form className="mb-6 flex flex-col gap-3 sm:flex-row" method="GET">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input name="q" defaultValue={query} placeholder="Search by name..." className="pl-9" />
        </div>
        {uniqueBranches.length > 0 && (
          <select
            name="branch"
            defaultValue={branchFilter}
            className="h-10 rounded-xl border border-input bg-card px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
          >
            <option value="">All branches</option>
            {uniqueBranches.map((b) => (
              <option key={b} value={b!}>
                {b}
              </option>
            ))}
          </select>
        )}
        {canManage && missingPhotoCount !== null && missingPhotoCount > 0 && (
          <label className="flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-input bg-card px-3 text-sm">
            <input
              type="checkbox"
              name="photo"
              value="missing"
              defaultChecked={missingPhoto}
              className="h-4 w-4 accent-primary"
            />
            Missing photo ({missingPhotoCount})
          </label>
        )}
        <Button type="submit" variant="outline">
          Filter
        </Button>
        {(query || branchFilter || missingPhoto) && (
          <Button variant="ghost" asChild>
            <Link href="/directory">Clear</Link>
          </Button>
        )}
      </form>

      {/* Member grid */}
      {(!members || members.length === 0) ? (
        <div className="py-16 text-center text-muted-foreground">
          <p>{missingPhoto ? 'Everyone here has a photo.' : 'No members found.'}</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {members.map((member: Member) => (
            <MemberCard
              key={member.id}
              member={member}
              tint={tintFor(member.family_branch, branchTints)}
              currentMemberId={currentMember?.id}
              viewerRole={(currentMember?.role as Role) ?? 'member'}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function MemberCard({
  member,
  tint,
  currentMemberId,
  viewerRole,
}: {
  member: Member
  tint: BranchTint
  currentMemberId?: string
  viewerRole: Role
}) {
  const isMe = member.id === currentMemberId
  // Month and day only — the year stays on the profile page, so the directory
  // is useful for spotting birthdays without broadcasting everyone's age.
  const birthday =
    member.date_of_birth &&
    (isMe || canViewField(member.visibility_settings, 'date_of_birth', viewerRole))
      ? formatBirthdayShort(member.date_of_birth)
      : null

  return (
    <Link href={`/directory/${member.id}`} className="block rounded-2xl">
      <Card className="group h-full overflow-hidden card-hover">
        {/* The branch's colour, as in the tree. */}
        <div
          className="h-1.5"
          style={{ backgroundColor: `hsl(var(--tree-tint-${tint}-ink) / ${tint === 'none' ? 0.15 : 0.55})` }}
          aria-hidden
        />
        <CardContent className="pt-5">
          <div className="flex flex-col items-center text-center">
            <Avatar className="mb-3 h-20 w-20 ring-4 ring-card shadow-card">
              {member.photo_url && (
                <AvatarImage src={member.photo_url} alt={member.name} className="object-cover" />
              )}
              <AvatarFallback
                className="text-xl"
                style={
                  tint === 'none'
                    ? undefined
                    : {
                        backgroundColor: `hsl(var(--tree-tint-${tint}))`,
                        color: `hsl(var(--tree-tint-${tint}-ink))`,
                      }
                }
              >
                {getInitials(member.name)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 w-full">
              <p className="truncate font-semibold">
                {member.name}
                {isMe && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}
              </p>
              {member.family_branch && (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {member.family_branch}
                </p>
              )}
              {birthday && (
                <p className="mt-1 flex items-center justify-center gap-1 truncate text-xs text-muted-foreground">
                  <Cake className="h-3 w-3 shrink-0" />
                  {birthday}
                </p>
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              {member.role !== 'member' && (
                <RoleBadge role={member.role} className="text-xs" />
              )}
              {/* Quiet on purpose: most of a new family hasn't joined yet, and a
                  badge on every card reads as an error rather than a fact. */}
              {member.created_by_proxy && (
                <span className="text-xs text-muted-foreground/80">Hasn&apos;t joined yet</span>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </Link>
  )
}
