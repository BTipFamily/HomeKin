import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import {
  FAMILY_COOKIE,
  FAMILY_PARAM,
  familyCookieOptions,
  findFamilyBySlug,
  isFamilyId,
  resolveActiveFamily,
  type MyFamily,
} from '@/lib/family'

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Refresh session — important for SSR
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { pathname } = request.nextUrl

  // Public paths that don't require auth. /api/webhooks/stripe is called
  // server-to-server by Stripe (authenticated via signature verification,
  // never a session cookie), /api/rsvp is opened by invitees who may
  // not have an account yet (authenticated by the unguessable token in
  // the URL), and /api/cron is called by Vercel Cron (authenticated by the
  // CRON_SECRET bearer token) — all three would otherwise get redirected to
  // /login before their handler ever runs. For the cron that failure is
  // completely silent: the scheduler follows the redirect, gets a 200 from the
  // login page, records a successful run, and not one reminder goes out.
  //
  // /terms and /privacy are public because they have to be readable by somebody
  // who has not signed up and never will: App Store Connect is given the privacy
  // policy as a URL and opens it without a session, and a reviewer reads both
  // before making an account. Behind the redirect they would resolve to a login
  // form, which reads as a broken link.
  //
  // /goodbye is public for a sharper reason. It is reached immediately after
  // deleting your own account, when the session has just been destroyed on
  // purpose — so it is guaranteed to arrive here with no user. Left off this
  // list it would bounce to /login every single time, and the last thing anyone
  // saw on their way out would be a sign-in form telling them nothing worked.
  //
  // The last three are what makes the app installable, and each fails in a way
  // that is hard to trace back to here:
  //
  //   /manifest.webmanifest — fetched by the browser on the landing page, where
  //     nobody is signed in yet. Redirected, it comes back as HTML, the manifest
  //     is discarded, and the install prompt simply never appears.
  //   /sw.js — registration refuses any response that is not JavaScript, so a
  //     redirect to /login means no service worker and no offline page, silently.
  //   /offline — precached at install time over the network. If that request
  //     redirects, the login page is what gets cached under the offline URL, and
  //     the thing shown to somebody with no signal is a sign-in form they cannot
  //     possibly complete.
  const isPublicPath =
    pathname.startsWith('/login') ||
    pathname.startsWith('/signup') ||
    pathname.startsWith('/terms') ||
    pathname.startsWith('/privacy') ||
    pathname.startsWith('/goodbye') ||
    pathname.startsWith('/offline') ||
    pathname === '/sw.js' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/api/auth') ||
    pathname === '/api/webhooks/stripe' ||
    pathname.startsWith('/api/rsvp') ||
    pathname.startsWith('/api/cron') ||
    pathname === '/'

  // An invite code opened signed out: that's a new account, which signup makes.
  // (Someone with a login can sign in from there and come back here.)
  if (!user && pathname === '/join') {
    const url = request.nextUrl.clone()
    url.pathname = request.nextUrl.searchParams.get('code') ? '/signup' : '/login'
    if (url.pathname === '/login') url.searchParams.set('next', '/join')
    return NextResponse.redirect(url)
  }

  if (!user && !isPublicPath) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('next', pathname)
    return NextResponse.redirect(url)
  }

  // Redirect authenticated users away from the landing page and login/signup,
  // unless they were sent here with an error (e.g. no matching member profile)
  // — otherwise this creates an infinite redirect loop with
  // /login?error=no_profile.
  //
  // Doing this here rather than in the page is what lets `/` stay static: the
  // session is already resolved above for every request, so the marketing page
  // never has to read a cookie to find out who is looking at it.
  const hasError = request.nextUrl.searchParams.has('error')
  // Already signed in and wanting to start a family: no second account needed.
  if (user && pathname === '/signup/start') {
    const url = request.nextUrl.clone()
    url.pathname = '/onboarding'
    url.search = ''
    return NextResponse.redirect(url)
  }
  // An invite link opened by someone already signed in: they join with the
  // login they have, rather than being sent to their current family's dashboard.
  const inviteCode = request.nextUrl.searchParams.get('code')
  if (user && pathname === '/signup' && inviteCode) {
    const url = request.nextUrl.clone()
    url.pathname = '/join'
    url.search = `?code=${encodeURIComponent(inviteCode)}`
    return NextResponse.redirect(url)
  }
  if (user && !hasError && (pathname === '/' || pathname === '/login' || pathname === '/signup')) {
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  // ---- Which family? ----
  //
  // Every database query is scoped to the family in the hk_family cookie (see
  // lib/family.ts). Two moments need deciding here, before any page renders:
  //
  //   * an emailed link carrying ?f=<slug> — an invite, reminder or statement
  //     for one particular family. It switches to that family (if the person
  //     belongs to it) and the parameter is dropped from the address bar;
  //   * no family cookie yet. A login with one family gets it silently; one
  //     with several goes to /families to choose; one with none goes there too.
  //
  // Otherwise the cookie is trusted as-is. The database checks it on every
  // query, so a stale one shows an empty page at worst, and the app layout
  // catches that and sends the person to choose.
  // /onboarding and /join are left out like /families: a new organizer, or a
  // login joining its first family, has no family yet, and sending them to
  // choose one would loop (or, for /join, drop the code they came with).
  if (
    user &&
    !isPublicPath &&
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/families') &&
    !pathname.startsWith('/onboarding') &&
    pathname !== '/join'
  ) {
    const familyParam = request.nextUrl.searchParams.get(FAMILY_PARAM)
    const cookieFamily = request.cookies.get(FAMILY_COOKIE)?.value

    if (familyParam || !isFamilyId(cookieFamily)) {
      const { data } = await supabase.rpc('my_families')
      const families = (data ?? []) as MyFamily[]

      if (familyParam) {
        const url = request.nextUrl.clone()
        url.searchParams.delete(FAMILY_PARAM)
        const response = withSessionCookies(NextResponse.redirect(url), supabaseResponse)
        const linked = findFamilyBySlug(families, familyParam)
        if (linked) response.cookies.set(FAMILY_COOKIE, linked.family_id, familyCookieOptions)
        return response
      }

      const chosen = resolveActiveFamily(families, cookieFamily)
      if (!chosen) {
        const url = request.nextUrl.clone()
        url.pathname = '/families'
        url.search = ''
        return withSessionCookies(NextResponse.redirect(url), supabaseResponse)
      }

      // Visible to this request's server components as well as stored.
      request.cookies.set(FAMILY_COOKIE, chosen.family_id)
      const response = withSessionCookies(NextResponse.next({ request }), supabaseResponse)
      response.cookies.set(FAMILY_COOKIE, chosen.family_id, familyCookieOptions)
      return response
    }
  }

  return supabaseResponse
}

/** Carries any refreshed Supabase session cookies over to a new response. */
function withSessionCookies(response: NextResponse, from: NextResponse): NextResponse {
  from.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
