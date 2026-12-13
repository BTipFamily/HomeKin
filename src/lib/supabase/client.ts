'use client'

import { createBrowserClient } from '@supabase/ssr'
import { FAMILY_COOKIE, familyHeaders } from '@/lib/family'

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null
}

// Sends the active family like the server client does, so uploads and other
// browser-side queries land in the family on screen.
//
// createBrowserClient keeps one client per page load, so the header is fixed
// when the page first creates it. Switching families therefore does a full page
// load (see components/layout/family-switcher.tsx), never a client-side push.
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { global: { headers: familyHeaders(readCookie(FAMILY_COOKIE)) } }
  )
}
