import { join } from 'node:path'
import {
  Cache,
  Command,
  HEALTH_CHECKS,
  healthCheck,
  Lock,
  PubSub,
  RateLimiter,
  ServiceProvider,
  SessionStore,
  TsootrError,
} from '@tsootr/core'
import { addMigrations, Database, DatabaseProvider } from '@tsootr/database'
import { DatabaseCache, DatabaseLock, DatabaseRateLimiter, DatabaseSessionStore, pruneExpired } from './database'
import { Redis, type RedisConfig } from './redis'
import { RedisCache, RedisLock, RedisPubSub, RedisRateLimiter, RedisSessionStore } from './redis-drivers'

/** Where a contract's data lives. `memory` is one process only: development and tests. */
export type CacheDriver = 'database' | 'redis' | 'memory'

/** `config/cache.ts`. */
export type CacheConfig = {
  /** `Cache`, `Lock` and `RateLimiter`. Default `'database'` (ADR-0002: Postgres first). */
  driver?: CacheDriver
  /** `SessionStore`. Default: the same as `driver`. */
  sessions?: CacheDriver
  /** `PubSub` across processes needs Redis (Bun.sql cannot LISTEN yet). Default: `redis` when `redis` is set. */
  pubsub?: 'redis' | 'memory'
  /** The Redis connection, for the drivers set to `redis` (usually `{ url: env.REDIS_URL }`). */
  redis?: RedisConfig
}

/** `tsootr cache:clear`: empty the cache (not locks, rate limits or sessions). */
export class CacheClearCommand extends Command {
  static signature = 'cache:clear'
  static description = 'Empty the cache'
  async handle() {
    await this.app.resolve(Cache).flush()
    this.info('Cache cleared')
    return 0
  }
}

/** `tsootr cache:prune`: delete expired rows of the database drivers (schedule it hourly). */
export class CachePruneCommand extends Command {
  static signature = 'cache:prune'
  static description = 'Delete expired cache entries, locks, rate limits and sessions'
  async handle() {
    this.info(`${await pruneExpired(this.app.resolve(Database))} expired row(s) deleted`)
    return 0
  }
}

/**
 * Binds core's `Cache`, `Lock`, `RateLimiter`, `SessionStore` (and `PubSub` on Redis) to the configured drivers;
 * `memory` keeps core's in-memory ones. Ships the tables' migration. With Redis, checks it at boot and adds the
 * `redis` health check.
 */
export class CacheProvider extends ServiceProvider {
  static dependsOn = [DatabaseProvider]

  register() {
    addMigrations(join(import.meta.dir, '../migrations'), 'cache')
    this.commands([CacheClearCommand, CachePruneCommand])
    const config = this.config()
    const driver = config.driver ?? 'database'
    const sessions = config.sessions ?? driver
    const pubsub = config.pubsub ?? (config.redis ? 'redis' : 'memory')

    if (this.usesRedis()) {
      this.app.singleton(Redis, () => {
        if (!config.redis?.url)
          throw new TsootrError('cache.no_redis', 'A cache driver is "redis": set cache.redis.url (env.REDIS_URL)')
        return new Redis(config.redis.url, config.redis.prefix ?? '', { connectTimeout: config.redis.connectTimeout })
      })
      const check = healthCheck('redis')
      this.app.singleton(check, (c) => ({ name: 'redis', check: () => c.resolve(Redis).ping() }))
      this.app.tag([check], HEALTH_CHECKS)
    }
    if (driver === 'database') {
      this.app.singleton(Cache, (c) => new DatabaseCache(c.resolve(Database)))
      this.app.singleton(Lock, (c) => new DatabaseLock(c.resolve(Database)))
      this.app.singleton(RateLimiter, (c) => new DatabaseRateLimiter(c.resolve(Database)))
    } else if (driver === 'redis') {
      this.app.singleton(Cache, (c) => new RedisCache(c.resolve(Redis)))
      this.app.singleton(Lock, (c) => new RedisLock(c.resolve(Redis)))
      this.app.singleton(RateLimiter, (c) => new RedisRateLimiter(c.resolve(Redis)))
    }
    if (sessions === 'database') this.app.singleton(SessionStore, (c) => new DatabaseSessionStore(c.resolve(Database)))
    else if (sessions === 'redis') this.app.singleton(SessionStore, (c) => new RedisSessionStore(c.resolve(Redis)))
    if (pubsub === 'redis') this.app.singleton(PubSub, (c) => new RedisPubSub(c.resolve(Redis)))
  }

  async boot() {
    if (!this.usesRedis()) return
    try {
      await this.app.resolve(Redis).ping()
    } catch (error) {
      // shutdown() is not called for a provider whose boot failed: don't leave a reconnecting client behind
      this.app.resolve(Redis).close()
      throw error
    }
  }

  async shutdown() {
    if (!this.usesRedis()) return
    const pubsub = this.app.resolve(PubSub)
    if (pubsub instanceof RedisPubSub) await pubsub.close()
    this.app.resolve(Redis).close()
  }

  private config(): CacheConfig {
    return this.app.config<CacheConfig | undefined>('cache') ?? {}
  }

  private usesRedis(): boolean {
    const c = this.config()
    return c.driver === 'redis' || c.sessions === 'redis' || (c.pubsub ?? (c.redis ? 'redis' : 'memory')) === 'redis'
  }
}
