import type { Env } from './env'

/** The todos module: `app.config('todos.remindersTo')`. */
export default (env: Env) => ({ remindersTo: env.TODOS_REMINDERS_TO })
