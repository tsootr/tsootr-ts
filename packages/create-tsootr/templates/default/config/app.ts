import { v } from '@tsootr/core'
import type { Env } from './env'

/** The time zone of the app's days and times: the clock, the schedule, dates on pages. */
export const timezone = 'UTC'

/** The environment variables of this app's own modules, checked with the rest (`config/env.ts`). */
export const appEnv = {
  TODOS_REMINDERS_TO: v.email().default('you@example.test'),
}

/** This app's own config: code reads it with `app.config('todos.remindersTo')`. */
export const appConfig = (env: Env) => ({
  todos: { remindersTo: env.TODOS_REMINDERS_TO },
})
