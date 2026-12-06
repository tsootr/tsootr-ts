import { Application, defineEnv, v } from '@tsootr/core'
import { modules } from './modules'

/** The fixture app: built per CLI run, as every app's main.ts (RFC 0002). */
export function createApp() {
  const env = defineEnv({ FIXTURE_GREETING: v.string(), TSOOTR_APP_KEY: v.string().optional() })
  return new Application({
    root: import.meta.dir,
    modules,
    configs: {
      app: { name: 'fixture-shop', key: env.TSOOTR_APP_KEY, env: process.env.TSOOTR_ENV },
      greeting: env.FIXTURE_GREETING,
    },
  })
}
