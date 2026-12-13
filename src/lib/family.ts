// Which family a request is for — the parts that are plain logic, shared by the
// server, the browser client and proxy.ts, and testable without a request.
//
// The active family is remembered in the `hk_family` cookie and sent to the
// database as the `x-homekin-family` header on every query. The database is
// what enforces it (active_family_id() in migration 037 honours the header only
// for a family the caller belongs to), so a stale or forged cookie gets nobody
// anything: at worst an empty screen, which the app layout turns into the
// family picker.

export const FAMILY_COOKIE = 'hk_family'
export const FAMILY_HEADER = 'x-homekin-family'

/** Query parameter emailed links use to say which family they belong to. */
export const FAMILY_PARAM = 'f'

export type FamilyStatus = 'setup' | 'pending_approval' | 'active' | 'suspended'

/** One row of my_families(): a family the signed-in login belongs to. */
export type MyFamily = {
  family_id: string
  name: string
  slug: string
  status: FamilyStatus
  cover_photo_path: string | null
  member_id: string
  role: 'member' | 'committee' | 'admin'
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isFamilyId(value: string | null | undefined): value is string {
  return !!value && UUID.test(value)
}

/** The header to send with database queries, or none. */
export function familyHeaders(familyId: string | null | undefined): Record<string, string> {
  return isFamilyId(familyId) ? { [FAMILY_HEADER]: familyId } : {}
}

/**
 * Picks the active family from the login's families.
 *
 * The cookie wins when it names one of them. Otherwise a login with exactly one
 * family gets it. With several and no valid cookie there is no answer: the
 * person chooses, rather than the app guessing and showing the wrong family.
 */
export function resolveActiveFamily(
  families: MyFamily[],
  cookieValue: string | null | undefined
): MyFamily | null {
  if (cookieValue) {
    const chosen = families.find((f) => f.family_id === cookieValue)
    if (chosen) return chosen
  }
  return families.length === 1 ? families[0] : null
}

/** A family addressed by slug, as emailed links do. */
export function findFamilyBySlug(families: MyFamily[], slug: string | null | undefined): MyFamily | null {
  if (!slug) return null
  return families.find((f) => f.slug === slug) ?? null
}

/** Cookie options for hk_family. Readable from the browser on purpose: the
 *  browser Supabase client sends the same header. It is an id, not a secret. */
export const familyCookieOptions = {
  path: '/',
  sameSite: 'lax' as const,
  httpOnly: false,
  secure: process.env.NODE_ENV === 'production',
  maxAge: 60 * 60 * 24 * 365,
}

/** Appends ?f=<slug> to a link so it opens in the right family. */
export function withFamilyParam(url: string, slug: string | null | undefined): string {
  if (!slug) return url
  try {
    const u = new URL(url)
    u.searchParams.set(FAMILY_PARAM, slug)
    return u.toString()
  } catch {
    const sep = url.includes('?') ? '&' : '?'
    return `${url}${sep}${FAMILY_PARAM}=${encodeURIComponent(slug)}`
  }
}

/**
 * Turns a family name into a URL slug: lower-case, ASCII letters and digits,
 * single hyphens. Matches the families.slug check constraint.
 */
export function slugifyFamilyName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
}
