import type { SupabaseClient, User } from '@supabase/supabase-js'
import { provisionMember } from '@/lib/auth-provision'

type Row = Record<string, unknown>

/**
 * An in-memory stand-in for the three tables provisionMember touches, enough of
 * the query builder to run it for real: filters, ordering, limits, single rows,
 * inserts and updates. Assertions are on the resulting table contents.
 */
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1

  const from = (table: string) => {
    const rows = (tables[table] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let values: Row = {}
    let sort: { col: string; asc: boolean } | null = null
    let max = Infinity

    const matching = () => {
      let out = rows.filter((r) => filters.every((f) => f(r)))
      if (sort) {
        const { col, asc } = sort
        out = [...out].sort((a, b) =>
          String(a[col]) < String(b[col]) ? (asc ? -1 : 1) : asc ? 1 : -1
        )
      }
      return out.slice(0, max)
    }

    const run = (): Row[] => {
      if (op === 'insert') {
        const row = { id: `new-${nextId++}`, created_at: '2026-12-13T00:00:00Z', ...values }
        rows.push(row)
        return [row]
      }
      if (op === 'update') {
        const hit = matching()
        for (const r of hit) Object.assign(r, values)
        return hit
      }
      return matching()
    }

    const chain = {
      select: () => chain,
      insert: (v: Row) => ((op = 'insert'), (values = v), chain),
      update: (v: Row) => ((op = 'update'), (values = v), chain),
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), chain),
      neq: (col: string, v: unknown) => (filters.push((r) => r[col] !== v), chain),
      is: (col: string, v: unknown) => (filters.push((r) => (r[col] ?? null) === v), chain),
      ilike: (col: string, v: string) => (
        filters.push((r) => String(r[col] ?? '').toLowerCase() === v.toLowerCase()), chain
      ),
      order: (col: string, o?: { ascending?: boolean }) => (
        (sort = { col, asc: o?.ascending !== false }), chain
      ),
      limit: (n: number) => ((max = n), chain),
      maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (resolve: (r: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: run(), error: null }).then(resolve),
    }
    return chain
  }

  return { from } as unknown as SupabaseClient
}

const user = (overrides: Partial<User> = {}) =>
  ({
    id: 'user-1',
    email: 'Jane@Example.com',
    email_confirmed_at: '2026-12-13T00:00:00Z',
    user_metadata: { name: 'Jane' },
    ...overrides,
  }) as User

const twoFamilies = () => [
  { id: 'fam-a', status: 'active' },
  { id: 'fam-b', status: 'active' },
]

describe('provisionMember across families', () => {
  test('an existing login with a valid code for family B gets a new row in B, A untouched', async () => {
    const members: Row[] = [
      { id: 'a1', family_id: 'fam-a', auth_user_id: 'user-1', email: 'jane@example.com', created_at: '2026-01-01' },
    ]
    const codes: Row[] = [{ code: 'JOINB', family_id: 'fam-b', used_at: null, expires_at: null }]
    const db = fakeDb({ members, invite_codes: codes, families: twoFamilies() })

    const result = await provisionMember(db, user(), 'joinb')

    expect(result).toMatchObject({ familyId: 'fam-b', joinedByInvite: true })
    expect(result?.memberId).not.toBe('a1')
    const inB = members.filter((m) => m.family_id === 'fam-b')
    expect(inB).toHaveLength(1)
    expect(inB[0]).toMatchObject({ auth_user_id: 'user-1', email: 'jane@example.com' })
    expect(members.find((m) => m.id === 'a1')).toMatchObject({ family_id: 'fam-a' })
    expect(codes[0]).toMatchObject({ used_by: result?.memberId })
  })

  test('two signups racing on one code: exactly one joins', async () => {
    const members: Row[] = []
    const codes: Row[] = [{ code: 'ONCE', family_id: 'fam-b', used_at: null, expires_at: null }]
    const db = fakeDb({ members, invite_codes: codes, families: twoFamilies() })

    const [first, second] = await Promise.all([
      provisionMember(db, user({ id: 'user-1', email: 'one@example.com' }), 'ONCE'),
      provisionMember(db, user({ id: 'user-2', email: 'two@example.com' }), 'ONCE'),
    ])

    expect([first, second].filter(Boolean)).toHaveLength(1)
    expect(members).toHaveLength(1)
    expect(codes[0].used_by).toBe(members[0].id)
  })

  test('a claimed code is given back when no profile could be made', async () => {
    const codes: Row[] = [{ code: 'KEEP', family_id: 'fam-b', used_at: null, expires_at: null }]
    const db = fakeDb({ members: [], invite_codes: codes, families: twoFamilies() })
    // Inserts into members come back empty, as a failed insert would.
    const failing = {
      from: (t: string) => {
        const chain = (db as unknown as { from: (t: string) => Record<string, unknown> }).from(t)
        if (t !== 'members') return chain
        return { ...chain, insert: () => ({ select: () => ({ single: async () => ({ data: null }) }) }) }
      },
    } as unknown as SupabaseClient

    expect(await provisionMember(failing, user(), 'KEEP')).toBeNull()
    expect(codes[0]).toMatchObject({ used_at: null })
  })

  test('a used code, no membership and several families creates nothing', async () => {
    const members: Row[] = []
    const db = fakeDb({
      members,
      invite_codes: [{ code: 'OLD', family_id: 'fam-b', used_at: '2026-01-01', expires_at: null }],
      families: twoFamilies(),
    })

    expect(await provisionMember(db, user(), 'OLD')).toBeNull()
    expect(members).toHaveLength(0)
  })

  test('an expired code is refused the same way', async () => {
    const members: Row[] = []
    const db = fakeDb({
      members,
      invite_codes: [{ code: 'LATE', family_id: 'fam-b', used_at: null, expires_at: '2000-01-01' }],
      families: twoFamilies(),
    })

    expect(await provisionMember(db, user(), 'LATE')).toBeNull()
    expect(members).toHaveLength(0)
  })

  test('without a code, a login in A and B gets the active family’s row', async () => {
    const members: Row[] = [
      { id: 'a1', family_id: 'fam-a', auth_user_id: 'user-1', created_at: '2026-01-01' },
      { id: 'b1', family_id: 'fam-b', auth_user_id: 'user-1', created_at: '2026-02-01' },
    ]
    const db = fakeDb({ members, invite_codes: [], families: twoFamilies() })

    const result = await provisionMember(db, user(), null, undefined, { activeFamilyId: 'fam-b' })

    expect(result).toEqual({ memberId: 'b1', familyId: 'fam-b', joinedByInvite: false })
    expect(members).toHaveLength(2)
  })

  test('never claims a pre-added profile in another family', async () => {
    const members: Row[] = [
      {
        id: 'proxy-b',
        family_id: 'fam-b',
        email: 'jane@example.com',
        created_by_proxy: true,
        auth_user_id: null,
        created_at: '2026-01-01',
      },
    ]
    const db = fakeDb({
      members,
      invite_codes: [{ code: 'JOINA', family_id: 'fam-a', used_at: null, expires_at: null }],
      families: twoFamilies(),
    })

    const result = await provisionMember(db, user(), 'JOINA')

    expect(result?.familyId).toBe('fam-a')
    expect(result?.memberId).not.toBe('proxy-b')
    expect(members.find((m) => m.id === 'proxy-b')).toMatchObject({ auth_user_id: null })
  })

  test('claims the pre-added profile in the family being joined', async () => {
    const members: Row[] = [
      {
        id: 'proxy-a',
        family_id: 'fam-a',
        email: 'jane@example.com',
        created_by_proxy: true,
        auth_user_id: null,
        created_at: '2026-01-01',
      },
    ]
    const db = fakeDb({
      members,
      invite_codes: [{ code: 'JOINA', family_id: 'fam-a', used_at: null, expires_at: null }],
      families: twoFamilies(),
    })

    const result = await provisionMember(db, user(), 'JOINA')

    expect(result).toMatchObject({ memberId: 'proxy-a', familyId: 'fam-a' })
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ auth_user_id: 'user-1', created_by_proxy: false })
  })

  test('a new login with no code joins nobody, even when only one family exists', async () => {
    // The organizer starting a family: before families existed this fell back
    // to the platform's only family and would have dropped them into it.
    const members: Row[] = [
      { id: 'm-other', family_id: 'fam-only', auth_user_id: 'someone-else', email: 'x@y.com' },
    ]
    const db = fakeDb({ members, invite_codes: [], families: [{ id: 'fam-only', status: 'active' }] })

    const result = await provisionMember(db, user(), null)

    expect(result).toBeNull()
    expect(members).toHaveLength(1)
  })

  test('a pre-added profile is never claimed on the address alone', async () => {
    // Any family's admin can pre-add any address, and a project that
    // auto-confirms signups never checks one: without a code, matching on the
    // address would hand over the profile or pull the person into that family.
    const members: Row[] = [
      {
        id: 'proxy-a',
        family_id: 'fam-a',
        auth_user_id: null,
        email: 'JANE@example.com',
        created_by_proxy: true,
        created_at: '2026-01-01',
      },
    ]
    const db = fakeDb({ members, invite_codes: [], families: twoFamilies() })

    expect(await provisionMember(db, user(), null)).toBeNull()
    expect(members).toHaveLength(1)
    expect(members[0].auth_user_id).toBeNull()
  })

  test('an unconfirmed address never claims a pre-added profile', async () => {
    const members: Row[] = [
      {
        id: 'proxy-a',
        family_id: 'fam-a',
        auth_user_id: null,
        email: 'jane@example.com',
        created_by_proxy: true,
        created_at: '2026-01-01',
      },
    ]
    const db = fakeDb({ members, invite_codes: [], families: twoFamilies() })

    expect(await provisionMember(db, user({ email_confirmed_at: undefined }), null)).toBeNull()
    expect(members[0].auth_user_id).toBeNull()
  })

  test('profiles pre-added in two families need a code to say which', async () => {
    const proxy = (id: string, family: string) => ({
      id,
      family_id: family,
      auth_user_id: null,
      email: 'jane@example.com',
      created_by_proxy: true,
      created_at: '2026-01-01',
    })
    const members: Row[] = [proxy('proxy-a', 'fam-a'), proxy('proxy-b', 'fam-b')]
    const db = fakeDb({ members, invite_codes: [], families: twoFamilies() })

    expect(await provisionMember(db, user(), null)).toBeNull()
    expect(members.every((m) => m.auth_user_id === null)).toBe(true)
  })

  test('a profile pre-added in a family that is not open yet is not claimed', async () => {
    const members: Row[] = [
      {
        id: 'proxy-s',
        family_id: 'fam-setup',
        auth_user_id: null,
        email: 'jane@example.com',
        created_by_proxy: true,
        created_at: '2026-01-01',
      },
    ]
    const db = fakeDb({ members, invite_codes: [], families: [{ id: 'fam-setup', status: 'setup' }] })

    expect(await provisionMember(db, user(), null)).toBeNull()
    expect(members[0].auth_user_id).toBeNull()
  })

  test("an invite code for a family that is not open yet admits nobody and stays unused", async () => {
    const members: Row[] = []
    const codes: Row[] = [{ code: 'EARLY', family_id: 'fam-setup', used_at: null, expires_at: null }]
    const db = fakeDb({
      members,
      invite_codes: codes,
      families: [{ id: 'fam-setup', status: 'pending_approval' }],
    })

    expect(await provisionMember(db, user(), 'EARLY')).toBeNull()
    expect(members).toHaveLength(0)
    expect(codes[0].used_at).toBeNull()
  })
})
