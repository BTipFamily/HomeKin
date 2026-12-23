'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { isCommitteeRole } from '@/lib/roles'
import { MAX_BULK_PHOTOS, isProfilePhotoPath } from '@/lib/photo-matching'

type PhotoToSave = {
  memberId: string
  /** Where the browser put the file in the profile-photos bucket. */
  path: string
  /** The committee was shown that this person already has a photo. */
  replace: boolean
}

/**
 * Points each person's profile at the photo just uploaded for them.
 *
 * Returns who was saved rather than throwing, so one refusal does not hide the
 * forty that worked.
 */
export async function saveProfilePhotos(
  photos: PhotoToSave[]
): Promise<{ savedIds: string[]; error: string | null }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { savedIds: [], error: 'Please sign in again.' }

  const { data: me } = await supabase
    .from('members')
    .select('role')
    .eq('auth_user_id', user.id)
    .single()
  if (!isCommitteeRole(me?.role)) {
    return { savedIds: [], error: 'Only the committee can add photos for other people.' }
  }
  if (!Array.isArray(photos) || photos.length > MAX_BULK_PHOTOS) {
    return { savedIds: [], error: `Save up to ${MAX_BULK_PHOTOS} photos at a time.` }
  }

  const savedIds: string[] = []
  for (const { memberId, path, replace } of photos) {
    if (!isProfilePhotoPath(memberId, path)) continue

    const { data: link } = supabase.storage.from('profile-photos').getPublicUrl(path)
    let update = supabase.from('members').update({ photo_url: link.publicUrl }).eq('id', memberId)
    // Someone may have added their own while the committee was matching names.
    if (!replace) update = update.is('photo_url', null)

    // The row coming back is the only proof: an update the database rules
    // refuse changes nothing and reports no error.
    const { data, error } = await update.select('id')
    if (error) console.error('[profile-photos] save failed:', error.message)
    else if (data.length > 0) savedIds.push(memberId)
  }

  if (savedIds.length > 0) {
    revalidatePath('/directory', 'layout')
    revalidatePath('/family-tree')
    revalidatePath('/dashboard')
  }
  return { savedIds, error: null }
}
