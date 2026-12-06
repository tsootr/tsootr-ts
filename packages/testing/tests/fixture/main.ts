import { AuthProvider } from '@tsootr/auth'
import { Application, Logger } from '@tsootr/core'
import { DatabaseProvider } from '@tsootr/database'
import { HttpProvider } from '@tsootr/http'
import { MailProvider } from '@tsootr/mail'
import { QueueProvider } from '@tsootr/queue'
import { notes, UserRepository } from './modules/notes'

/** The fixture app (RFC 0002 main.ts). `databaseUrl` is a throwaway database made by the test file. */
export function createApp(databaseUrl = process.env.DATABASE_URL) {
  const app = new Application({
    root: import.meta.dir,
    modules: [notes],
    configs: {
      app: { name: 'Notes', url: 'https://notes.test', key: 'k'.repeat(32), env: 'test' },
      database: { url: databaseUrl },
      auth: { users: UserRepository, passwords: { memoryCost: 4096, timeCost: 1 } },
      mail: { from: 'notes@notes.test' },
      log: { write: () => {} },
    },
  }).useProviders([HttpProvider, DatabaseProvider, AuthProvider, QueueProvider, MailProvider])
  app.singleton(Logger, () => Logger.null())
  return app
}
