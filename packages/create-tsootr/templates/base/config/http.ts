import type { HttpConfig } from '@tsootr/http'
import type { Env } from './env'

/** The web server: `app.config('http.port')`. */
export default (env: Env) => ({ port: env.PORT }) satisfies HttpConfig
