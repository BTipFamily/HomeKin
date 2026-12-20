import type { Role } from '@/types/database'

/**
 * Who can run a reunion: plan events, manage members, see everyone's money.
 * Treasurer is committee with money powers on top, so it is included here
 * everywhere committee was.
 */
export function isCommitteeRole(role: string | null | undefined): boolean {
  return role === 'committee' || role === 'treasurer' || role === 'admin'
}

/** Who can move money: confirm or reject manual payments, record them, refund. */
export function isMoneyRole(role: string | null | undefined): boolean {
  return role === 'treasurer' || role === 'admin'
}

export const ROLE_LABELS: Record<Role, string> = {
  member: 'Member',
  committee: 'Committee',
  treasurer: 'Treasurer',
  admin: 'Admin',
}
