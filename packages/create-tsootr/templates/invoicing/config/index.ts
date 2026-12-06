import type { Typed } from '@tsootr/core'
import app from './app'
import auth from './auth'
import database from './database'
import { type Env, readEnv } from './env'
import http from './http'
import invoices from './invoices'
import mail from './mail'
import telemetry from './telemetry'

/**
 * The app's config: one file per namespace, listed here (RFC 0003 §4). To add one, write `config/<name>.ts` and list
 * it below; code reads it with `app.config('invoices.currency')`.
 */
export function configs(env: Env = readEnv()) {
  return {
    app: app(env),
    database: database(env),
    http: http(env),
    mail: mail(env),
    telemetry: telemetry(env),
    auth: auth(env),
    invoices: invoices(env),
  }
}

declare module '@tsootr/core' {
  // biome-ignore lint/suspicious/noEmptyInterface: types the paths of `app.config()`
  interface Config extends Typed<ReturnType<typeof configs>> {}
}
