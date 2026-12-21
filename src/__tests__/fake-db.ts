import type { SupabaseClient } from '@supabase/supabase-js'

export type Row = Record<string, unknown>

/**
 * An in-memory stand-in for the tables provisionMember and the join action touch, enough of
 * the query builder to run it for real: filters, ordering, limits, single rows,
 * inserts and updates. Assertions are on the resulting table contents.
 */
export function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1

  const from = (table: string) => {
    const rows = (tables[table] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
    let values: Row = {}
    let sort: { col: string; asc: boolean } | null = null
    let max = Infinity

    const matching = () => {
      let out = rows.filter((r) => filters.every((f) => f(r)))
      if (sort) {
        const { col, asc } = sort
        out = [...out].sort((a, b) =>
          String(a[col]) < String(b[col]) ? (asc ? -1 : 1) : asc ? 1 : -1
        )
      }
      return out.slice(0, max)
    }

    const run = (): Row[] => {
      if (op === 'insert') {
        const row = { id: `new-${nextId++}`, created_at: '2026-12-13T00:00:00Z', ...values }
        rows.push(row)
        return [row]
      }
      if (op === 'update') {
        const hit = matching()
        for (const r of hit) Object.assign(r, values)
        return hit
      }
      if (op === 'delete') {
        const hit = matching()
        for (const r of hit) rows.splice(rows.indexOf(r), 1)
        return hit
      }
      return matching()
    }

    const chain = {
      select: () => chain,
      insert: (v: Row) => ((op = 'insert'), (values = v), chain),
      update: (v: Row) => ((op = 'update'), (values = v), chain),
      delete: () => ((op = 'delete'), chain),
      not: (col: string, _is: string, v: unknown) => (
        filters.push((r) => (r[col] ?? null) !== v), chain
      ),
      eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), chain),
      neq: (col: string, v: unknown) => (filters.push((r) => r[col] !== v), chain),
      is: (col: string, v: unknown) => (filters.push((r) => (r[col] ?? null) === v), chain),
      ilike: (col: string, v: string) => (
        filters.push((r) => String(r[col] ?? '').toLowerCase() === v.toLowerCase()), chain
      ),
      order: (col: string, o?: { ascending?: boolean }) => (
        (sort = { col, asc: o?.ascending !== false }), chain
      ),
      limit: (n: number) => ((max = n), chain),
      maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (resolve: (r: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: run(), error: null }).then(resolve),
    }
    return chain
  }

  return { from } as unknown as SupabaseClient
}
