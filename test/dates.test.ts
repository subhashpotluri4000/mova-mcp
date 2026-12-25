import { expect, it } from 'vitest'
import { todayIn } from '../src/lib/tasks'

it('uses the date in India, not the server’s date', () => {
  expect(todayIn('Asia/Kolkata', new Date('2026-12-25T19:00:00Z'))).toBe('2026-12-26')
  expect(todayIn('UTC', new Date('2026-12-25T19:00:00Z'))).toBe('2026-12-25')
})
