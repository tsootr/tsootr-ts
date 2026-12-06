import { v } from '@tsootr/core'
import type { Env } from './env'

/** The time zone of the app's days and times: the clock, the schedule, dates on pages. */
export const timezone = 'Africa/Nairobi'

/** The environment variables of this app's own modules, checked with the rest (`config/env.ts`). */
export const appEnv = {
  SHOP_CURRENCY: v.currency().default('KES'),
  // the payment provider signs its calls with this; unset, `POST /api/orders/:ref/paid` refuses every call
  SHOP_PAYMENTS_SECRET: v.secret().min(16).optional(),
}

/** This app's own config: code reads it with `app.config('shop.currency')`. */
export const appConfig = (env: Env) => ({
  shop: { currency: env.SHOP_CURRENCY, paymentsSecret: env.SHOP_PAYMENTS_SECRET },
})
