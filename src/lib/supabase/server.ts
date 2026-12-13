import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { FAMILY_COOKIE, familyHeaders } from '@/lib/family'

/**
 * The signed-in user's client, governed by RLS.
 *
 * Sends the active family (the hk_family cookie) as the x-homekin-family
 * header, which is what scopes every query to one family — see migration 037.
 * `familyId` overrides the cookie, for the moment right after switching
 * families, before the browser has the new cookie.
 */
export async function createClient(options?: { familyId?: string | null }) {
  const cookieStore = await cookies()
  const familyId =
    options?.familyId !== undefined ? options.familyId : cookieStore.get(FAMILY_COOKIE)?.value

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: familyHeaders(familyId) },
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Called from a Server Component — cookies can't be set.
            // Middleware handles session refresh instead.
          }
        },
      },
    }
  )
}

// Service-role client (bypasses RLS) — server-side only.
//
// It also bypasses the family wall. Every query on a family table made with it
// must filter on family_id itself (or go through a parent row that does).
// Prefer createClient() unless the bypass is genuinely needed.
export function createServiceClient() {
  const { createClient } = require('@supabase/supabase-js')
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}
