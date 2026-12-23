import { isCommitteeRole } from '@/lib/roles'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { Button } from '@/components/ui/button'
import { ArrowLeft } from 'lucide-react'
import PhotosClient from './photos-client'

export default async function BulkPhotosPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: me } = await supabase
    .from('members')
    .select('role')
    .eq('auth_user_id', user.id)
    .single()
  if (!isCommitteeRole(me?.role)) redirect('/directory')

  const { data: members } = await supabase
    .from('members')
    .select('id, name, family_branch, photo_url')
    .order('name')

  const people = (members ?? [])
    .map((m) => ({
      id: m.id as string,
      name: m.name as string,
      branch: m.family_branch as string | null,
      hasPhoto: m.photo_url !== null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Button variant="ghost" size="sm" asChild className="mb-4 -ml-2">
        <Link href="/directory">
          <ArrowLeft className="mr-1.5 h-4 w-4" />
          Directory
        </Link>
      </Button>

      <h1 className="text-2xl font-bold">Add Photos for the Family</h1>
      <p className="mt-1 text-muted-foreground">
        Add many photos at once, check who is in each one, and save them together.
      </p>

      <div className="mt-6">
        <PhotosClient people={people} />
      </div>
    </div>
  )
}
