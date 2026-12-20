// What stage a reunion is at.
//
// The invariant worth protecting: these helpers are advisory. Nothing here may
// grow into permission. A family asked for a deposit while the committee is
// still "planning" has to be able to pay it, so the only question these answer
// is what the app leads with.

import {
  REUNION_PHASES,
  currentPhase,
  hasReached,
  nextPhase,
  phaseCopy,
  phaseIndex,
  primaryCallToAction,
  shouldInviteRegistration,
  type ReunionPhase,
} from '@/lib/reunion-phase'

describe('phase ordering', () => {
  it('runs in the order a reunion actually moves through', () => {
    expect(REUNION_PHASES).toEqual([
      'draft',
      'planning',
      'registration',
      'finalized',
      'completed',
    ])
  })

  it('knows what has been reached', () => {
    expect(hasReached('registration', 'planning')).toBe(true)
    expect(hasReached('registration', 'registration')).toBe(true)
    expect(hasReached('planning', 'registration')).toBe(false)
  })

  it('advances one step and stops at the end', () => {
    expect(nextPhase('draft')).toBe('planning')
    expect(nextPhase('finalized')).toBe('completed')
    expect(nextPhase('completed')).toBeNull()
  })

  it('treats an unrecognised phase as planning rather than throwing', () => {
    // The column is a CHECK constraint, but a row written before a future
    // phase is added should still render.
    const unknown = 'archived' as ReunionPhase
    expect(phaseIndex(unknown)).toBe(REUNION_PHASES.indexOf('planning'))
    expect(phaseCopy(unknown).label).toBe('Planning')
  })

  it('reads the removed interest stage as planning', () => {
    // The column still allows it and older reunions may still hold it.
    const stored = 'interest' as ReunionPhase
    expect(currentPhase('interest')).toBe('planning')
    expect(phaseCopy(stored).label).toBe('Planning')
    expect(nextPhase(stored)).toBe('registration')
  })

  it('leaves a current stage as it is', () => {
    for (const phase of REUNION_PHASES) expect(currentPhase(phase)).toBe(phase)
  })
})

describe('what the app leads with', () => {
  it('points each phase at the thing someone came to do', () => {
    expect(primaryCallToAction('draft')).toBe('setup')
    expect(primaryCallToAction('planning')).toBe('watch')
    expect(primaryCallToAction('registration')).toBe('register')
    expect(primaryCallToAction('finalized')).toBe('schedule')
    expect(primaryCallToAction('completed')).toBe('photos')
  })

  it('invites registration once it is open, and while everything is set', () => {
    expect(shouldInviteRegistration('registration')).toBe(true)
    expect(shouldInviteRegistration('finalized')).toBe(true)
  })

  it('does not invite registration before there is a date', () => {
    // Not the same as forbidding it — see the module comment.
    expect(shouldInviteRegistration('draft')).toBe(false)
    expect(shouldInviteRegistration('planning')).toBe(false)
  })

  it('gives every phase copy for both audiences', () => {
    for (const phase of REUNION_PHASES) {
      const copy = phaseCopy(phase)
      expect(copy.label.length).toBeGreaterThan(0)
      expect(copy.memberSummary.length).toBeGreaterThan(0)
      expect(copy.committeeSummary.length).toBeGreaterThan(0)
    }
  })
})
