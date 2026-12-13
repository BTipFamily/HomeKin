import type { User } from '@supabase/supabase-js'
import { fakeDb, type Row } from './fake-db'

// The action reads the signed-in user, writes through the service role and sets
// the family cookie. All three are stood in for here; the database is the same
// in-memory fake the provisioning tests use, so the real provisionMember runs.
const state = vi.hoisted(() => ({
  user: null as User | null,
  db: null as unknown,
  cookies: new Map<string, string>(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
  createServiceClient: () => state.db,
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: (name: string, value: string) => state.cookies.set(name, value) }),
}))

import { joinFamilyWithCode } from '@/lib/actions/join-family'

const jane = {
  id: 'user-1',
  email: 'jane@example.com',
  email_confirmed_at: '2026-12-13T00:00:00Z',
  user_metadata: { name: 'Jane' },
} as unknown as User

const families = () => [
  { id: 'fam-a', status: 'active' },
  { id: 'fam-b', status: 'active' },
  { id: 'fam-c', status: 'pending_approval' },
]

/** Jane is in family A; a code for B is waiting. */
function setup(extra: { members?: Row[]; invite_codes?: Row[] } = {}) {
  const members: Row[] = [
    {
      id: 'jane-a',
      family_id: 'fam-a',
      auth_user_id: 'user-1',
      name: 'Jane Smith',
      phone: '555-0100',
      family_branch: "Ruth's side",
      email: 'jane@example.com',
      created_at: '2026-01-01',
    },
    ...(extra.members ?? []),
  ]
  const invite_codes: Row[] = [
    { code: 'BBBB2222', family_id: 'fam-b', used_at: null, expires_at: null },
    ...(extra.invite_codes ?? []),
  ]
  state.db = fakeDb({ members, invite_codes, families: families() })
  state.user = jane
  state.cookies.clear()
  return { members, invite_codes }
}

const join = (code: string) => {
  const form = new FormData()
  form.set('code', code)
  return joinFamilyWithCode({ status: 'idle' }, form)
}

test('joins a second family, carrying name and phone but not branch', async () => {
  const { members, invite_codes } = setup()

  expect(await join(' bbbb2222 ')).toEqual({ status: 'done', next: '/dashboard' })

  const inB = members.filter((m) => m.family_id === 'fam-b')
  expect(inB).toHaveLength(1)
  expect(inB[0]).toMatchObject({
    auth_user_id: 'user-1',
    name: 'Jane Smith',
    phone: '555-0100',
    family_branch: null,
    role: 'member',
  })
  expect(members.filter((m) => m.family_id === 'fam-a')).toHaveLength(1)
  expect(invite_codes[0].used_at).not.toBeNull()
  expect(invite_codes[0].used_by).toBe(inB[0].id)
  expect(state.cookies.get('hk_family')).toBe('fam-b')
})

test('claims the profile family B pre-added for her, rather than making a second', async () => {
  const { members } = setup({
    members: [
      {
        id: 'proxy-b',
        family_id: 'fam-b',
        auth_user_id: null,
        email: 'JANE@example.com',
        name: 'Aunt Jane',
        created_by_proxy: true,
        created_at: '2025-01-01',
      },
    ],
  })

  expect((await join('BBBB2222')).status).toBe('done')
  const inB = members.filter((m) => m.family_id === 'fam-b')
  expect(inB).toHaveLength(1)
  expect(inB[0]).toMatchObject({ id: 'proxy-b', auth_user_id: 'user-1', created_by_proxy: false })
})

test('a code for a family she is already in just switches, and stays unused', async () => {
  const { members, invite_codes } = setup({
    invite_codes: [{ code: 'AAAA1111', family_id: 'fam-a', used_at: null, expires_at: null }],
  })

  expect(await join('AAAA1111')).toEqual({ status: 'done', next: '/dashboard' })
  expect(members).toHaveLength(1)
  expect(invite_codes.find((c) => c.code === 'AAAA1111')?.used_at).toBeNull()
  expect(state.cookies.get('hk_family')).toBe('fam-a')
})

test.each([
  ['NOPE0000', 'invalid', "doesn't match"],
  ['USED0000', 'used', 'already been used'],
  ['OLD00000', 'expired', 'expired'],
  ['CCCC3333', 'not open', "isn't open"],
])('%s (%s) is refused with a reason and changes nothing', async (code, _why, message) => {
  const { members, invite_codes } = setup({
    invite_codes: [
      { code: 'USED0000', family_id: 'fam-b', used_at: '2026-01-01', expires_at: null },
      { code: 'OLD00000', family_id: 'fam-b', used_at: null, expires_at: '2020-01-01' },
      { code: 'CCCC3333', family_id: 'fam-c', used_at: null, expires_at: null },
    ],
  })
  const before = JSON.stringify(invite_codes)

  const result = await join(code)

  expect(result.status).toBe('error')
  expect(result.status === 'error' && result.message).toContain(message)
  expect(members).toHaveLength(1)
  expect(JSON.stringify(invite_codes)).toBe(before)
  expect(state.cookies.size).toBe(0)
})

test('a login in no family yet joins its first', async () => {
  const members: Row[] = []
  state.db = fakeDb({
    members,
    invite_codes: [{ code: 'BBBB2222', family_id: 'fam-b', used_at: null, expires_at: null }],
    families: families(),
  })
  state.user = jane
  state.cookies.clear()

  expect((await join('BBBB2222')).status).toBe('done')
  expect(members).toEqual([expect.objectContaining({ family_id: 'fam-b', name: 'Jane' })])
  expect(state.cookies.get('hk_family')).toBe('fam-b')
})

test('signed out, nothing happens', async () => {
  const { invite_codes } = setup()
  state.user = null

  expect((await join('BBBB2222')).status).toBe('error')
  expect(invite_codes[0].used_at).toBeNull()
})

test('a refused code is handed back so the form can keep it', async () => {
  setup()
  const result = await join('nope0000')
  expect(result).toMatchObject({ status: 'error', code: 'NOPE0000' })
})

describe('familyOfCodeIfMember', () => {
  test("names the code's family only when the login belongs to it", async () => {
    const { familyOfCodeIfMember } = await import('@/lib/member-linking')
    setup({
      invite_codes: [{ code: 'AAAA1111', family_id: 'fam-a', used_at: '2026-01-01', expires_at: null }],
    })
    const db = state.db as Parameters<typeof familyOfCodeIfMember>[0]

    // A spent code from her own family's old invite email: still recognized.
    expect(await familyOfCodeIfMember(db, 'user-1', 'aaaa1111')).toBe('fam-a')
    // A family she's not in: nothing.
    expect(await familyOfCodeIfMember(db, 'user-1', 'BBBB2222')).toBeNull()
    expect(await familyOfCodeIfMember(db, 'user-2', 'AAAA1111')).toBeNull()
    expect(await familyOfCodeIfMember(db, 'user-1', 'NOPE0000')).toBeNull()
    expect(await familyOfCodeIfMember(db, 'user-1', undefined)).toBeNull()
  })
})
