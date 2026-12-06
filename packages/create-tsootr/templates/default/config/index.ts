import type { Typed } from '@tsootr/core'
import app from './app'
import database from './database'
import { type Env, readEnv } from './env'
import http from './http'
import mail from './mail'
import telemetry from './telemetry'
import todos from './todos'

/**
 * The app's config: one file per namespace, listed here (RFC 0003 §4). To add one, write `config/<name>.ts` and list
 * it below; code reads it with `app.config('todos.remindersTo')`.
 */
export function configs(env: Env = readEnv()) {
  return {
    app: app(env),
    database: database(env),
    http: http(env),
    mail: mail(env),
    telemetry: telemetry(env),
    todos: todos(env),
  }
}

declare module '@tsootr/core' {
  // biome-ignore lint/suspicious/noEmptyInterface: types the paths of `app.config()`
  interface Config extends Typed<ReturnType<typeof configs>> {}
}
