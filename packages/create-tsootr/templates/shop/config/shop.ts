import type { Env } from './env'

/** The shop module: `app.config('shop.currency')`. */
export default (env: Env) => ({ currency: env.SHOP_CURRENCY, paymentsSecret: env.SHOP_PAYMENTS_SECRET })
