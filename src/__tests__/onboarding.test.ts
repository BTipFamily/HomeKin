import { cleanFamilyName, ONBOARDING_STEPS, slugCandidates } from '@/lib/onboarding'
import { slugifyFamilyName } from '@/lib/family'

describe('cleanFamilyName', () => {
  test('trims and collapses whitespace', () => {
    expect(cleanFamilyName('  The   Johnson\n Family ')).toBe('The Johnson Family')
  })
  test('caps the length at 80', () => {
    expect(cleanFamilyName('x'.repeat(200))).toHaveLength(80)
  })
  test('empty input stays empty, so the action can refuse it', () => {
    expect(cleanFamilyName('   ')).toBe('')
    expect(cleanFamilyName(null)).toBe('')
  })
})

describe('slugCandidates', () => {
  test('tries the name itself first, then numbered variants', () => {
    expect(slugCandidates('johnson-family', 3)).toEqual([
      'johnson-family',
      'johnson-family-2',
      'johnson-family-3',
    ])
  })
  test('every candidate is a valid family slug', () => {
    const valid = /^[a-z0-9]+(-[a-z0-9]+)*$/
    for (const slug of slugCandidates(slugifyFamilyName("The O'Brien-Núñez Family"))) {
      expect(slug).toMatch(valid)
    }
  })
  test('no base, no candidates', () => {
    expect(slugCandidates('')).toEqual([])
  })
})

test('the steps run family, payments, invite, go live', () => {
  expect(ONBOARDING_STEPS.map((s) => s.key)).toEqual(['family', 'payments', 'invite', 'finish'])
})
