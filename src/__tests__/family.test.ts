import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  familyHeaders,
  isFamilyId,
  resolveActiveFamily,
  slugifyFamilyName,
  withFamilyParam,
  type MyFamily,
} from '@/lib/family'

const A = '17f00000-0000-0000-0000-00000000000a'
const B = '17f00000-0000-0000-0000-00000000000b'

const family = (id: string, slug: string): MyFamily =>
  ({ family_id: id, slug, name: slug, status: 'active', role: 'member' }) as MyFamily

describe('resolveActiveFamily', () => {
  const both = [family(A, 'a'), family(B, 'b')]

  test('the cookie wins when it names one of the login’s families', () => {
    expect(resolveActiveFamily(both, B)?.family_id).toBe(B)
  })

  test('a cookie for a family the login is not in is ignored', () => {
    expect(resolveActiveFamily([family(A, 'a')], B)?.family_id).toBe(A)
  })

  test('a single family is chosen without a cookie', () => {
    expect(resolveActiveFamily([family(A, 'a')], undefined)?.family_id).toBe(A)
  })

  test('several families and no valid cookie means the person must choose', () => {
    expect(resolveActiveFamily(both, undefined)).toBeNull()
    expect(resolveActiveFamily(both, 'not-a-family')).toBeNull()
  })

  test('no families, no answer', () => {
    expect(resolveActiveFamily([], A)).toBeNull()
  })
})

describe('family header and id', () => {
  test('only a well-formed uuid becomes a header', () => {
    expect(isFamilyId(A)).toBe(true)
    expect(isFamilyId("x' or 1=1")).toBe(false)
    expect(familyHeaders(A)).toEqual({ 'x-homekin-family': A })
    expect(familyHeaders('nope')).toEqual({})
    expect(familyHeaders(null)).toEqual({})
  })
})

describe('withFamilyParam', () => {
  test('adds f to an absolute link, keeping existing params', () => {
    expect(withFamilyParam('https://x.test/reunion/1/signups?payment=success', 'smiths')).toBe(
      'https://x.test/reunion/1/signups?payment=success&f=smiths'
    )
  })

  test('leaves the link alone without a slug', () => {
    expect(withFamilyParam('https://x.test/a', null)).toBe('https://x.test/a')
  })
})

describe('slugifyFamilyName', () => {
  test('makes a lower-case, hyphenated ASCII slug', () => {
    expect(slugifyFamilyName('  The Núñez–Smith Family! ')).toBe('the-nunez-smith-family')
  })
})

/**
 * The service-role client bypasses RLS, so a file using it is where one family's
 * rows can leak into another's. Every such file must either filter by family or
 * be listed here with the reason it does not need to. A new file fails this test
 * until someone has looked at it.
 */
describe('service-role call sites', () => {
  const reviewed: Record<string, string> = {
    'lib/supabase/server.ts': 'defines the client',
    'lib/actions/signup.ts': 'auth admin API and globally unique invite codes only',
    'lib/actions/photos.ts': 'storage removal after an RLS-checked row delete',
    'lib/actions/account.ts': 'deletes the caller’s own login after delete_my_account',
    'lib/actions/signups.ts': 'balances keyed by the caller’s own family-scoped member id',
    'lib/actions/group-pricing.ts': 'called only after family-checked server actions',
    'app/api/presence/route.ts': 'updates last_seen_at on the caller’s own rows',
    'app/api/webhooks/stripe/route.ts': 'ids come from Stripe metadata the server set',
    'app/api/cron/reconcile-payments/route.ts': 'platform-wide reconciliation by design',
    'app/api/auth/callback/route.ts': 'provisionMember resolves the family',
    'app/api/auth/confirm/route.ts': 'provisionMember resolves the family',
    'app/api/auth/provision-member/route.ts': 'provisionMember resolves the family',
    'app/api/rsvp/[token]/route.ts': 'keyed by an unguessable invitation token',
    'app/join/page.tsx': 'familyOfCodeIfMember: only a family the caller already belongs to',
  }

  const root = join(__dirname, '..')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (name === '__tests__' || name === 'node_modules') continue
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(name)) files.push(path)
    }
  }
  walk(root)

  const users = files.filter((f) => readFileSync(f, 'utf8').includes('createServiceClient('))

  test.each(users.map((f) => [f.slice(root.length + 1)]))('%s filters by family or is reviewed', (rel) => {
    const source = readFileSync(join(root, rel), 'utf8')
    const filters = /family_id|familyId|familySlugFor/.test(source)
    expect(filters || rel in reviewed).toBe(true)
  })
})
