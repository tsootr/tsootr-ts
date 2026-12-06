import type { Env } from './env'

/** The invoices module: `app.config('invoices.currency')`. */
export default (env: Env) => ({ currency: env.INVOICES_CURRENCY, payWithinDays: 14 })
