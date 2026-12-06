import { v } from '@tsootr/core'
import type { Env } from './env'

/** The environment variables of this app's own modules, checked with the rest (`config/env.ts`). */
export const appEnv = {
  TODOS_REMINDERS_TO: v.email().default('you@example.test'),
}

/** The app itself: `app.config('app.timezone')`. */
export default (env: Env) => ({
  name: '{{title}}',
  env: env.TSOOTR_ENV,
  key: env.TSOOTR_APP_KEY,
  url: env.TSOOTR_APP_URL,
  // the time zone of the app's days and times: the clock, the schedule, dates on pages
  timezone: 'UTC',
})
