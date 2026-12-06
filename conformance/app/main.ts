import { Application, defineEnv, v } from '@tsootr/core'
import { DatabaseProvider } from '@tsootr/database'
import { HttpProvider } from '@tsootr/http'
import { QueueProvider } from '@tsootr/queue'
import { VueProvider } from '@tsootr/vue'
import { conformance } from './modules/conformance'

/** The reference app (spec/conformance/README.md): what the conformance suite drives through the CLI and HTTP. */
export function createApp() {
  const env = defineEnv({
    TSOOTR_ENV: v.enum(['development', 'test', 'production']).default('development'),
    TSOOTR_APP_KEY: v.secret().min(32),
    DATABASE_URL: v.url(),
    CONFORMANCE_VALUE: v.string().default('unset'),
  })
  return new Application({
    root: import.meta.dir,
    modules: [conformance],
    configs: {
      app: { name: 'conformance', env: env.TSOOTR_ENV, key: env.TSOOTR_APP_KEY },
      database: { url: env.DATABASE_URL },
      conformance: { value: env.CONFORMANCE_VALUE },
    },
  }).useProviders([HttpProvider, DatabaseProvider, QueueProvider, VueProvider])
}
