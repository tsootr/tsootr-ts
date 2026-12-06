import { v } from '@tsootr/core'
import type { Env } from './env'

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

/** The app itself: `app.config('app.timezone')`. */
export default (env: Env) => ({
  name: '{{title}}',
  env: env.TSOOTR_ENV,
  key: env.TSOOTR_APP_KEY,
  url: env.TSOOTR_APP_URL,
  // the time zone of the app's days and times: the clock, the schedule, opening hours, times on pages
  timezone: 'Africa/Nairobi',
})
