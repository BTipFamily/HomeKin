'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  Home,
  Users,
  GitBranch,
  LogOut,
  Settings,
  ChevronDown,
  Menu,
  X,
  BookOpen,
  UserCog,
} from 'lucide-react'
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { cn, getInitials } from '@/lib/utils'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import type { Member, Reunion } from '@/types/database'
import type { MyFamily } from '@/lib/family'
import { FamilySwitcher } from '@/components/layout/family-switcher'

interface AppNavProps {
  member: Member
  reunions: Reunion[]
  families: MyFamily[]
  activeFamily: MyFamily
  currentReunionId?: string
}

export function AppNav({ member, reunions, families, activeFamily, currentReunionId }: AppNavProps) {
  const router = useRouter()
  const pathname = usePathname()
  const [mobileOpen, setMobileOpen] = useState(false)

  async function handleSignOut() {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push('/login')
    router.refresh()
  }

  // currentReunionId is never actually passed in by any layout, so fall
  // back to parsing it out of the URL — this is what names the current
  // reunion on the switcher while on a /reunion/[id]/... page.
  const pathReunionId = pathname.match(/^\/reunion\/([^/]+)/)?.[1]
  const currentReunion = reunions.find((r) => r.id === (currentReunionId ?? pathReunionId))

  const navLinks = [
    { href: '/dashboard', label: 'Dashboard', icon: Home },
    { href: '/directory', label: 'Directory', icon: Users },
    { href: '/family-tree', label: 'Family Tree', icon: GitBranch },
  ]

  // A reunion's own sections are not up here any more: they live in the
  // reunion layout (components/layout/reunion-nav.tsx) as a tab row on desktop
  // and a bottom bar on a phone. This bar keeps what is global, plus the switcher.
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + '/')

  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/85 backdrop-blur-xl supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Logo */}
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2">
            <Link href="/dashboard" className="flex items-center gap-2" aria-label="HomeKin home">
              {/* A tiny static SVG: next/image would add nothing here. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/brand/homekin-mark.svg"
                alt=""
                width={32}
                height={32}
                className="h-8 w-8 rounded-[10px] shadow-[0_4px_12px_-4px_hsl(var(--primary)/0.6)]"
              />
              <span className="hidden font-serif text-xl font-bold tracking-tight text-foreground sm:inline lg:hidden xl:inline">
                HomeKin
              </span>
            </Link>
            <FamilySwitcher families={families} active={activeFamily} />
          </div>

          {/* Desktop nav */}
          <nav className="hidden lg:flex items-center gap-1">
            {navLinks.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                className={cn(
                  'flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium transition-colors',
                  isActive(href)
                    ? 'bg-primary/10 text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.15)]'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </Link>
            ))}

            {/* Reunion switcher */}
            {reunions.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="max-w-[16rem] gap-1.5 rounded-full">
                    <span className="truncate">{currentReunion ? currentReunion.name : 'Reunions'}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>Reunions</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {reunions.map((r) => (
                    <DropdownMenuItem key={r.id} asChild>
                      <Link href={`/reunion/${r.id}`}>{r.name} ({r.year})</Link>
                    </DropdownMenuItem>
                  ))}
                  {member.role !== 'member' && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem asChild>
                        <Link href="/reunion/new">+ New Reunion</Link>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

          </nav>
        </div>

        {/* Right side */}
        <div className="flex items-center gap-2">
          {/* Guides — on every screen, next to your photo, because the moment
              you need instructions is the moment you are already lost. */}
          <Button
            variant="ghost"
            size="icon"
            asChild
            className={cn(
              'h-10 w-10 rounded-full',
              pathname.startsWith('/guides') ? 'bg-primary/10 text-primary' : 'text-muted-foreground'
            )}
          >
            <Link href="/guides" title="How-to guides">
              <BookOpen className="h-5 w-5" />
              <span className="sr-only">How-to guides</span>
            </Link>
          </Button>

          {/* User menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="relative h-10 w-10 rounded-full p-0">
                <Avatar className="h-10 w-10 ring-2 ring-background shadow-card">
                  {member.photo_url && <AvatarImage src={member.photo_url} alt={member.name} />}
                  <AvatarFallback>{getInitials(member.name)}</AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">{member.name}</p>
                  <p className="text-xs leading-none text-muted-foreground">{member.email}</p>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href={`/directory/${member.id}/edit`}>
                  <Settings className="mr-2 h-4 w-4" />
                  Edit Profile
                </Link>
              </DropdownMenuItem>
              {/* Blocked people, the terms, and deleting your account. Reachable
                  in two taps from anywhere, which is what App Store guideline
                  5.1.1(v) means by an account you can delete yourself. */}
              <DropdownMenuItem asChild>
                <Link href="/account">
                  <UserCog className="mr-2 h-4 w-4" />
                  Your Account
                </Link>
              </DropdownMenuItem>
              {member.role === 'admin' && (
                <DropdownMenuItem asChild>
                  <Link href="/admin">
                    <Settings className="mr-2 h-4 w-4" />
                    Admin
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleSignOut}>
                <LogOut className="mr-2 h-4 w-4" />
                Sign Out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Mobile toggle */}
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full lg:hidden"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            aria-controls="mobile-menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      {/* Mobile nav */}
      {mobileOpen && (
        <nav id="mobile-menu" aria-label="Main" className="border-t border-border/60 lg:hidden">
          <div className="space-y-1 px-4 py-3">
            {navLinks.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex min-h-11 items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium',
                  isActive(href)
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-accent'
                )}
              >
                <Icon className="h-4 w-4" />
                {label}
              </Link>
            ))}
            {/* The reunion switcher, which used to be desktop-only — on a phone
                the only way to another reunion was back via the dashboard. */}
            {reunions.length > 0 && (
              <>
                <div className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Reunions
                </div>
                {reunions.map((r) => (
                  <Link
                    key={r.id}
                    href={`/reunion/${r.id}`}
                    onClick={() => setMobileOpen(false)}
                    aria-current={r.id === currentReunion?.id ? 'page' : undefined}
                    className={cn(
                      'flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium',
                      r.id === currentReunion?.id
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted-foreground hover:bg-accent'
                    )}
                  >
                    {r.name} ({r.year})
                  </Link>
                ))}
                {member.role !== 'member' && (
                  <Link
                    href="/reunion/new"
                    onClick={() => setMobileOpen(false)}
                    className="flex min-h-11 items-center rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-accent"
                  >
                    + New Reunion
                  </Link>
                )}
                <div className="my-2 border-t" />
              </>
            )}
            <Link
              href="/guides"
              onClick={() => setMobileOpen(false)}
              className={cn(
                'flex min-h-11 items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium',
                pathname.startsWith('/guides')
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-accent'
              )}
            >
              <BookOpen className="h-4 w-4" />
              Guides
            </Link>
            <button
              onClick={handleSignOut}
              className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-accent"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </nav>
      )}
    </header>
  )
}
