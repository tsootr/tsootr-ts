import type { AuthConfig } from '@tsootr/auth'
import { v } from '@tsootr/core'
import type { Env } from './env'

/** The time zone of the app's days and times: the clock, the schedule, invoice dates. */
export const timezone = 'Africa/Nairobi'

/** The environment variables of this app's own modules, checked with the rest (`config/env.ts`). */
export const appEnv = {
  INVOICES_CURRENCY: v.currency().default('KES'),
}

/** This app's own config: code reads it with `app.config('invoices.currency')`. */
export const appConfig = (env: Env) => ({
  // who may sign in: the users of modules/accounts (a lazy import, so config does not load the modules)
  auth: { users: () => import('../modules/accounts').then((m) => m.UserRepository) } satisfies AuthConfig,
  invoices: { currency: env.INVOICES_CURRENCY, payWithinDays: 14 },
})
