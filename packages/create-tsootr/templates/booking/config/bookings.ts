import type { Env } from './env'

/** The bookings module: `app.config('bookings.hours')`. */
export default (env: Env) => ({
  // the days of the week bookings are taken: 0 is Sunday
  hours: { opens: env.BOOKINGS_OPENS, closes: env.BOOKINGS_CLOSES, days: [1, 2, 3, 4, 5, 6] },
  // how far ahead customers may book
  daysAhead: 30,
})
