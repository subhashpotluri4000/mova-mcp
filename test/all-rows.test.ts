import { expect, it } from 'vitest'
import { allRows } from '../src/lib/access'

/** Like the database: never more than 1000 rows at a time, but the true count. */
const table = (size: number) => async (from: number, to: number) => ({
  data: Array.from({ length: Math.max(0, Math.min(size, to + 1, from + 1000) - from) }, (_, i) => from + i),
  error: null,
  count: size,
})

it('totals include every row, past the 1000 the database returns at once', async () => {
  for (const size of [0, 1, 999, 1000, 1001, 2500]) {
    const all = await allRows(table(size))
    expect([all.length, new Set(all).size]).toEqual([size, size])
  }
})

it('refuses rather than giving a total that is too low', async () => {
  await expect(allRows(table(5001))).rejects.toThrow('too much data')
  await expect(allRows(async () => ({ data: [], error: null, count: 3 }))).rejects.toThrow('changed while reading')
  await expect(allRows(async () => ({ data: null, error: { message: 'x' }, count: null }))).rejects.toThrow('database')
})
