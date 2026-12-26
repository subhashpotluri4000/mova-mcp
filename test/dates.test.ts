import { expect, it } from 'vitest'
import { addDays, daysBetween, localTime, startOfDay, todayIn } from '../src/lib/dates'

it('uses the date in India, not the server’s date', () => {
  expect(todayIn('Asia/Kolkata', new Date('2026-12-25T19:00:00Z'))).toBe('2026-12-26')
  expect(todayIn('UTC', new Date('2026-12-25T19:00:00Z'))).toBe('2026-12-25')
})

it('finds where a day starts in a time zone, also when the clocks change', () => {
  expect(startOfDay('2026-12-25', 'Asia/Kolkata')).toBe('2026-12-24T18:30:00.000Z')
  expect(startOfDay('2026-12-25', 'UTC')).toBe('2026-12-25T00:00:00.000Z')
  expect(startOfDay('2026-03-08', 'America/New_York')).toBe('2026-03-08T05:00:00.000Z')
  expect(startOfDay('2026-03-09', 'America/New_York')).toBe('2026-03-09T04:00:00.000Z')
})

it('counts days and shows local times', () => {
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3)
  expect(localTime('2026-12-25T19:05:00Z', 'Asia/Kolkata')).toBe('2026-12-26 00:35')
})
