import { Clock } from '@tsootr/core'
import type { HttpContext } from '@tsootr/http'
import { BookingRepository } from './repositories'
import { freeSlots, type Hours } from './slots'
import type { Service } from './tables'

/** The calendar day (`YYYY-MM-DD`) of an instant in a time zone. */
export const dayOf = (instant: Date, timezone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(instant)

/** The first and last days customers may book: today, and `bookings.daysAhead` days later. */
export function bookableDays({ app, get }: Pick<HttpContext, 'app' | 'get'>) {
  const clock = get(Clock)
  return { first: clock.today(), last: clock.today(app.config<number>('bookings.daysAhead')) }
}

/**
 * The free start times of `service` on `day`, from the opening hours and the bookings already made. None outside the
 * bookable days.
 */
export async function freeTimes(ctx: Pick<HttpContext, 'app' | 'get'>, service: Service, day: string) {
  const { app, get } = ctx
  const days = bookableDays(ctx)
  if (day < days.first || day > days.last) return []
  const clock = get(Clock)
  const dayStart = clock.atLocal(day, '00:00')
  const taken = await get(BookingRepository).takenBetween(
    service.id,
    dayStart,
    new Date(dayStart.getTime() + 86_400_000),
  )
  return freeSlots(clock, day, service.minutes, app.config<Hours>('bookings.hours'), taken)
}
