'use client'

import * as React from 'react'
import * as AvatarPrimitive from '@radix-ui/react-avatar'
import { cn } from '@/lib/utils'

const Avatar = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Root>
>(({ className, ...props }, ref) => (
  <AvatarPrimitive.Root
    ref={ref}
    className={cn('relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full', className)}
    {...props}
  />
))
Avatar.displayName = AvatarPrimitive.Root.displayName

const AvatarImage = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Image>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Image>
>(({ className, ...props }, ref) => (
  <AvatarPrimitive.Image
    ref={ref}
    className={cn('aspect-square h-full w-full object-cover', className)}
    {...props}
  />
))
AvatarImage.displayName = AvatarPrimitive.Image.displayName

/** The six branch tints from globals.css (see lib/branch-tint.ts). */
const FALLBACK_TINTS = ['clay', 'wheat', 'sage', 'teal', 'plum', 'lilac'] as const

/**
 * A steady tint for some initials: the same letters always get the same
 * colour, so a page of people reads as faces rather than a wall of identical
 * beige circles. A page that knows the person's branch (the directory) passes
 * the branch tint as `style`, which wins over this.
 */
function fallbackTint(text: string): React.CSSProperties {
  let hash = 0
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const tint = FALLBACK_TINTS[hash % FALLBACK_TINTS.length]
  return {
    backgroundColor: `hsl(var(--tree-tint-${tint}))`,
    color: `hsl(var(--tree-tint-${tint}-ink))`,
  }
}

const AvatarFallback = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Fallback>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Fallback>
>(({ className, style, children, ...props }, ref) => (
  <AvatarPrimitive.Fallback
    ref={ref}
    className={cn(
      'flex h-full w-full items-center justify-center rounded-full bg-muted text-sm font-semibold',
      className
    )}
    style={typeof children === 'string' && children ? { ...fallbackTint(children), ...style } : style}
    {...props}
  >
    {children}
  </AvatarPrimitive.Fallback>
))
AvatarFallback.displayName = AvatarPrimitive.Fallback.displayName

export { Avatar, AvatarImage, AvatarFallback }
