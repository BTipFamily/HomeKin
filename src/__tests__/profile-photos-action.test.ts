import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb, type Row } from './fake-db'

let tables: Record<string, Row[]>

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    ...fakeDb(tables),
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    storage: {
      from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://x/${path}` } }) }),
    },
  }),
}))

const { saveProfilePhotos } = await import('@/lib/actions/profile-photos')

const photoOf = (id: string) => tables.members.find((m) => m.id === id)?.photo_url

beforeEach(() => {
  tables = {
    members: [
      { id: 'm1', auth_user_id: 'u1', role: 'committee', photo_url: null },
      { id: 'm2', role: 'member', photo_url: null },
      { id: 'm3', role: 'member', photo_url: 'https://x/old.jpg' },
    ],
  }
})

describe('saveProfilePhotos', () => {
  it('saves a new photo and a replacement the committee agreed to', async () => {
    const result = await saveProfilePhotos([
      { memberId: 'm2', path: 'm2/1.jpg', replace: false },
      { memberId: 'm3', path: 'm3/1.jpg', replace: true },
    ])
    expect(result).toEqual({ savedIds: ['m2', 'm3'], error: null })
    expect(photoOf('m2')).toBe('https://x/m2/1.jpg')
    expect(photoOf('m3')).toBe('https://x/m3/1.jpg')
  })

  it('leaves alone a photo that appeared in the meantime', async () => {
    const result = await saveProfilePhotos([{ memberId: 'm3', path: 'm3/1.jpg', replace: false }])
    expect(result.savedIds).toEqual([])
    expect(photoOf('m3')).toBe('https://x/old.jpg')
  })

  it('refuses ordinary members, and a file in someone else’s folder', async () => {
    const wrongFolder = await saveProfilePhotos([{ memberId: 'm2', path: 'm3/1.jpg', replace: false }])
    expect(wrongFolder.savedIds).toEqual([])

    tables.members[0].role = 'member'
    const refused = await saveProfilePhotos([{ memberId: 'm2', path: 'm2/1.jpg', replace: false }])
    expect(refused.error).toMatch(/Only the committee/)
    expect(photoOf('m2')).toBeNull()
  })
})
