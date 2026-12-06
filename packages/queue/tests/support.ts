import { describe } from 'bun:test'
import { join } from 'node:path'
import { Application, Logger } from '@tsootr/core'
import { Database, DatabaseProvider, Migrator, sql } from '@tsootr/database'
import { SQL } from 'bun'
import { type QueueConfig, QueueProvider } from '../src'

/** Integration tests need DATABASE_URL (.env.test locally, the Postgres service in CI); they skip without it. */
export const DATABASE_URL = process.env.DATABASE_URL
export const describeDb = DATABASE_URL ? describe : describe.skip

/**
 * A booted app with Database and Queue on a throwaway database (created empty, migrated, dropped by `drop()`).
 * One per test file: tests clear the queue tables with `reset()`.
 */
export async function queueApp(config: QueueConfig = {}, before?: (app: Application) => void) {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const name = `tsootr_queue_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const admin = new SQL(Object.assign(new URL(DATABASE_URL), { pathname: '/postgres' }).toString(), { max: 1 })
  await admin.unsafe(`create database "${name}"`)
  const url = Object.assign(new URL(DATABASE_URL), { pathname: `/${name}` }).toString()
  const app = new Application({
    configs: { app: { env: 'test' }, database: { url, pool: { max: 8 } }, queue: config },
  }).useProviders([DatabaseProvider, QueueProvider])
  app.singleton(Logger, () => Logger.null())
  before?.(app)
  await app.start()
  const db = app.resolve(Database)
  await new Migrator(db, {
    packageMigrations: [{ dir: join(import.meta.dir, '../migrations'), module: 'queue' }],
  }).migrate()
  return {
    app,
    db,
    async reset() {
      await db.exec(sql`truncate tsootr_jobs, tsootr_failed_jobs`)
    },
    async drop() {
      await app.shutdown()
      await admin.unsafe(`drop database if exists "${name}" with (force)`)
      await admin.close()
    },
  }
}
