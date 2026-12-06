import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  Application,
  Cache,
  Lock,
  Logger,
  MemoryCache,
  MemoryLock,
  MemoryRateLimiter,
  MemorySessionStore,
  PubSub,
  RateLimiter,
  SessionStore,
} from '@tsootr/core'
import { Database, DatabaseProvider, Migrator, sql } from '@tsootr/database'
import { SQL } from 'bun'
import {
  type CacheConfig,
  CacheProvider,
  DatabaseCache,
  DatabaseLock,
  DatabaseRateLimiter,
  DatabaseSessionStore,
  pruneExpired,
  Redis,
  RedisCache,
  RedisLock,
  RedisPubSub,
  RedisRateLimiter,
  RedisSessionStore,
} from '../src'
import { cacheContract, lockContract, rateLimiterContract, sessionStoreContract } from './contract'

const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL

// memory: core's drivers, held to the same contract
cacheContract('memory', () => new MemoryCache())
lockContract('memory', () => new MemoryLock())
rateLimiterContract('memory', () => new MemoryRateLimiter())
sessionStoreContract('memory', () => new MemorySessionStore())

// Postgres: a throwaway database, migrated with the cache tables, shared by the contract suites below
const name = `tsootr_cache_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
const admin = DATABASE_URL
  ? new SQL(Object.assign(new URL(DATABASE_URL), { pathname: '/postgres' }).toString(), { max: 1 })
  : undefined
const dbUrl = DATABASE_URL ? Object.assign(new URL(DATABASE_URL), { pathname: `/${name}` }).toString() : ''
let db: Database
beforeAll(async () => {
  if (!admin) return
  await admin.unsafe(`create database "${name}"`)
  db = new Database({ url: dbUrl, pool: { max: 20 } })
  await new Migrator(db, {
    packageMigrations: [{ dir: join(import.meta.dir, '../migrations'), module: 'cache' }],
  }).migrate()
})
afterAll(async () => {
  if (!admin) return
  await db?.close()
  await admin.unsafe(`drop database if exists "${name}" with (force)`)
  await admin.close()
})

if (DATABASE_URL) {
  cacheContract('database', () => new DatabaseCache(db))
  lockContract('database', () => new DatabaseLock(db))
  rateLimiterContract('database', () => new DatabaseRateLimiter(db))
  sessionStoreContract('database', () => new DatabaseSessionStore(db))
}

// Redis: a key prefix of its own, removed afterwards
const redis = REDIS_URL ? new Redis(REDIS_URL, `tsootr-test-${process.pid}:`) : undefined
afterAll(async () => {
  if (!redis) return
  for await (const key of redis.scan('*')) await redis.send('UNLINK', [key])
  redis.close()
})
if (redis) {
  cacheContract('redis', () => new RedisCache(redis))
  lockContract('redis', () => new RedisLock(redis))
  rateLimiterContract('redis', () => new RedisRateLimiter(redis))
  sessionStoreContract('redis', () => new RedisSessionStore(redis))
}

describe.skipIf(!DATABASE_URL)('database drivers', () => {
  test('cache and locks ignore the caller transaction: a rollback keeps what they wrote', async () => {
    const cache = new DatabaseCache(db)
    await db
      .transaction(async () => {
        await cache.set('tx', 'kept')
        throw new Error('rollback')
      })
      .catch(() => {})
    expect(await cache.get('tx')).toBe('kept')
  })

  test('pruneExpired() deletes expired rows of every table', async () => {
    await db.exec(sql`truncate tsootr_cache, tsootr_locks, tsootr_rate_limits, tsootr_sessions`)
    await new DatabaseCache(db).set('gone', 1, 1)
    await new DatabaseCache(db).set('stays', 1)
    await new DatabaseLock(db).acquire('gone', 1)
    await new DatabaseSessionStore(db).write('gone', {}, 1)
    await Bun.sleep(10)
    expect(await pruneExpired(db)).toBe(3)
    expect(await db.value(sql`select count(*)::int from tsootr_cache`)).toBe(1)
  })
})

describe.skipIf(!DATABASE_URL)('CacheProvider', () => {
  const boot = async (cache: CacheConfig) => {
    const app = new Application({ configs: { database: { url: dbUrl }, cache } })
    app.useProviders([DatabaseProvider, CacheProvider]).singleton(Logger, () => Logger.null())
    await app.start()
    return app
  }

  test('database by default: Cache, Lock, RateLimiter and SessionStore on Postgres; PubSub stays in memory', async () => {
    const app = await boot({})
    expect(app.resolve(Cache)).toBeInstanceOf(DatabaseCache)
    expect(app.resolve(Lock)).toBeInstanceOf(DatabaseLock)
    expect(app.resolve(RateLimiter)).toBeInstanceOf(DatabaseRateLimiter)
    expect(app.resolve(SessionStore)).toBeInstanceOf(DatabaseSessionStore)
    expect(app.resolve(PubSub)).not.toBeInstanceOf(RedisPubSub)
    await app.shutdown()
  })

  test('memory keeps core drivers; a redis driver without a URL says what to set', async () => {
    const app = await boot({ driver: 'memory' })
    expect(app.resolve(Cache)).toBeInstanceOf(MemoryCache)
    await app.shutdown()
    await expect(boot({ driver: 'redis' })).rejects.toThrow(/cache.redis.url/)
  })

  test.skipIf(!REDIS_URL)('redis for the cache, database for sessions; PubSub on Redis', async () => {
    const app = await boot({ driver: 'redis', sessions: 'database', redis: { url: REDIS_URL as string } })
    expect(app.resolve(Cache)).toBeInstanceOf(RedisCache)
    expect(app.resolve(SessionStore)).toBeInstanceOf(DatabaseSessionStore)
    expect(app.resolve(PubSub)).toBeInstanceOf(RedisPubSub)
    await app.shutdown()
  })
})
