const DAY = 86_400_000

/** Dates as yyyy-mm-dd, times as "yyyy-mm-dd hh:mm", both in the given time zone. */
const parts = (timeZone: string, at: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }).format(at)

export const todayIn = (timeZone: string, now = new Date()) => parts(timeZone, now).slice(0, 10)
export const localTime = (iso: string, timeZone: string) => parts(timeZone, new Date(iso)).slice(0, 16)

/** Whole days from one yyyy-mm-dd date to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY)
export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10)

/** The moment a calendar day begins in a time zone, for comparing with the database's timestamps. */
export function startOfDay(date: string, timeZone: string) {
  const midnightUtc = Date.parse(date)
  const offsetAt = (at: number) => Date.parse(`${parts(timeZone, new Date(at)).replace(' ', 'T')}Z`) - at
  // Twice, because the offset can differ between the first guess and the real moment (summer time).
  const guess = midnightUtc - offsetAt(midnightUtc)
  return new Date(midnightUtc - offsetAt(guess)).toISOString()
}
