'use client'

import { Check, ChevronDown } from 'lucide-react'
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
 * The family on screen, and — for somebody in more than one — the way to
 * another.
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
  if (families.length < 2) {
    return <span className="max-w-[12rem] truncate text-sm font-medium text-muted-foreground">{active.name}</span>
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="max-w-[14rem] gap-1.5">
          <span className="truncate">{active.name}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Your families</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {families.map((f) => (
          <DropdownMenuItem key={f.family_id} asChild>
            <a href={`/families/select?id=${f.family_id}`} className="flex items-center justify-between gap-4">
              <span className="truncate">{f.name}</span>
              {f.family_id === active.family_id && <Check className="h-4 w-4 shrink-0" />}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
