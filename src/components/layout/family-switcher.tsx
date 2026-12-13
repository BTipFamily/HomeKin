'use client'

import { Check, ChevronDown, Plus, UserPlus } from 'lucide-react'
import { startFamilyEnabled } from '@/lib/feature-flags'
import type { MyFamily } from '@/lib/family'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'

/**
 * The family on screen, the way to another for somebody in more than one,
 * and the way into one more with an invite code.
 *
 * Plain <a> links to /families/select, not next/link: switching must be a full
 * page load, because the browser Supabase client fixes its family header when
 * the page first creates it (lib/supabase/client.ts).
 */
export function FamilySwitcher({
  families,
  active,
}: {
  families: MyFamily[]
  active: MyFamily
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="max-w-[14rem] gap-1.5">
          <span className="truncate">{active.name}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>{families.length > 1 ? 'Your families' : 'Your family'}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {families.map((f) => (
          <DropdownMenuItem key={f.family_id} asChild>
            <a href={`/families/select?id=${f.family_id}`} className="flex items-center justify-between gap-4">
              <span className="truncate">{f.name}</span>
              {f.family_id === active.family_id && <Check className="h-4 w-4 shrink-0" />}
            </a>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href="/join" className="flex items-center gap-2">
            <UserPlus className="h-4 w-4" />
            Join another family
          </a>
        </DropdownMenuItem>
        {startFamilyEnabled() && (
          <DropdownMenuItem asChild>
            <a href="/onboarding" className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Start a new family
            </a>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
