import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb, type Row } from './fake-db'

let tables: Record<string, Row[]>

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    ...fakeDb(tables),
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
  }),
}))

const { addSuggestions } = await import('@/lib/actions/agenda-draft')

const tour = { ideaId: 'i1', name: 'Boat tour', date: '2027-07-03', time: '10:00', durationMinutes: 180 }
const picnic = { ideaId: null, name: 'Picnic', date: '2027-07-02', time: '17:00', durationMinutes: 120 }
const names = () => tables.sub_events.map((e) => e.name)

beforeEach(() => {
  tables = {
    members: [{ id: 'm1', auth_user_id: 'u1', role: 'committee' }],
    reunions: [
      { id: 'r1', start_date: '2027-07-02', end_date: '2027-07-04', agenda_published_at: null },
    ],
    reunion_ideas: [
      {
        id: 'i1',
        reunion_id: 'r1',
        title: 'Boat tour',
        description: 'Bring hats',
        location_name: 'The dock',
        finalized_at: '2027-01-01',
        promoted_sub_event_id: null,
      },
    ],
    sub_events: [],
  }
})

describe('addSuggestions', () => {
  it('adds the ticked ones, with a finalized activity’s own details and link', async () => {
    const state = await addSuggestions('r1', [tour, picnic])
    expect(state.status).toBe('success')
    expect(tables.sub_events).toHaveLength(2)
    expect(tables.sub_events[0]).toMatchObject({
      name: 'Boat tour',
      description: 'Bring hats',
      location_name: 'The dock',
      date: '2027-07-03',
      cost_per_person: 0,
    })
    expect(tables.reunion_ideas[0].promoted_sub_event_id).toBe(tables.sub_events[0].id)
  })

  it('takes its event back out when someone else links the activity first', async () => {
    // Lands between reading the list and linking, the one moment the check
    // before it cannot see.
    const push = tables.sub_events.push.bind(tables.sub_events)
    tables.sub_events.push = (...rows: Row[]) => {
      if (rows[0].name === 'Boat tour') tables.reunion_ideas[0].promoted_sub_event_id = 'theirs'
      return push(...rows)
    }
    const state = await addSuggestions('r1', [tour, picnic])
    expect(names()).toEqual(['Picnic'])
    expect(tables.reunion_ideas[0].promoted_sub_event_id).toBe('theirs')
    expect(state.status).toBe('warning')
    expect(state.message).toContain('Not added: “Boat tour”')
  })

  it('refuses an ordinary member, and an agenda already shared', async () => {
    tables.members[0].role = 'member'
    expect((await addSuggestions('r1', [picnic])).message).toMatch(/Only the committee/)
    tables.members[0].role = 'committee'
    tables.reunions[0].agenda_published_at = '2027-01-01'
    expect((await addSuggestions('r1', [picnic])).message).toMatch(/already shared/)
    expect(names()).toEqual([])
  })

  it('does not add the same thing twice', async () => {
    await addSuggestions('r1', [picnic])
    expect((await addSuggestions('r1', [picnic])).status).toBe('error')
    expect(names()).toEqual(['Picnic'])
  })
})
