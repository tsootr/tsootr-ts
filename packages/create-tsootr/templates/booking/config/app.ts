import { v } from '@tsootr/core'
import type { Env } from './env'

/** The time zone of the app's days and times: the clock, the schedule, opening hours, times on pages. */
export const timezone = 'Africa/Nairobi'

/** The environment variables of this app's own modules, checked with the rest (`config/env.ts`). */
export const appEnv = {
  BOOKINGS_OPENS: v
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default('09:00'),
  BOOKINGS_CLOSES: v
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default('18:00'),
}

/** This app's own config: code reads it with `app.config('bookings.hours')`. */
export const appConfig = (env: Env) => ({
  bookings: {
    // the days of the week bookings are taken: 0 is Sunday
    hours: { opens: env.BOOKINGS_OPENS, closes: env.BOOKINGS_CLOSES, days: [1, 2, 3, 4, 5, 6] },
    // how far ahead customers may book
    daysAhead: 30,
  },
})
