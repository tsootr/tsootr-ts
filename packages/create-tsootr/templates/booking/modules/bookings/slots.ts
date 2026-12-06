import type { Clock } from '@tsootr/core'

/** Opening hours: `'09:00'` to `'18:00'` on the listed days of the week (0 is Sunday), in the clock's time zone. */
export type Hours = { opens: string; closes: string; days: number[] }

/** A time already taken. */
type Taken = { startsAt: Date; endsAt: Date }

/**
 * The start times free on `day` (`YYYY-MM-DD`) for a service of `minutes`: every `minutes` from opening, ending by
 * closing, after now, and overlapping no booking. Times are wall-clock times in the clock's time zone, so a salon in
 * Nairobi opens at 09:00 Nairobi time wherever the server runs.
 */
export function freeSlots(clock: Clock, day: string, minutes: number, hours: Hours, taken: Taken[]): Date[] {
  if (!hours.days.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) return []
  const step = minutes * 60_000
  const closes = clock.atLocal(day, hours.closes).getTime()
  const now = clock.now().getTime()
  const free: Date[] = []
  for (let start = clock.atLocal(day, hours.opens).getTime(); start + step <= closes; start += step) {
    const end = start + step
    if (start <= now) continue
    if (taken.some((t) => t.startsAt.getTime() < end && t.endsAt.getTime() > start)) continue
    free.push(new Date(start))
  }
  return free
}
