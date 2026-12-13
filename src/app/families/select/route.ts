import { NextResponse, type NextRequest } from 'next/server'
import { getMyFamilies } from '@/lib/family-context'
import { FAMILY_COOKIE, familyCookieOptions } from '@/lib/family'

/**
 * GET /families/select?id=<family id>&next=/somewhere
 *
 * Makes a family the active one and goes on. A plain link rather than a server
 * action because switching has to be a full page load: the browser Supabase
 * client fixes its family header when the page first creates it.
 *
 * Only a family the signed-in login belongs to can be chosen; anything else
 * goes to the picker. `next` must be a path on this site.
 */
export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id')
  const next = safeNext(request.nextUrl.searchParams.get('next'), request.url)

  const families = await getMyFamilies()
  const chosen = families.find((f) => f.family_id === id)

  if (!chosen) {
    return NextResponse.redirect(new URL('/families', request.url))
  }

  const response = NextResponse.redirect(next)
  response.cookies.set(FAMILY_COOKIE, chosen.family_id, familyCookieOptions)
  return response
}

/**
 * The `next` target, kept on this site. Checked after resolving with the same
 * parser that builds the redirect: a prefix check alone lets `/\evil.com`
 * through, which the URL parser reads as `//evil.com`.
 */
function safeNext(nextParam: string | null, requestUrl: string): URL {
  const base = new URL(requestUrl)
  const fallback = new URL('/dashboard', base)
  if (!nextParam || !nextParam.startsWith('/') || /[\\\t\n\r]/.test(nextParam)) return fallback
  try {
    const target = new URL(nextParam, base)
    return target.origin === base.origin ? target : fallback
  } catch {
    return fallback
  }
}
