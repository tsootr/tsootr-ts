import {
  Cache,
  type Duration,
  Lock,
  type LockHandle,
  parseDuration,
  parseRate,
  type RateLimit,
  RateLimiter,
  type RateLimitResult,
  type SessionData,
  SessionStore,
} from '@tsootr/core'
import { type Database, type SqlFragment, sql } from '@tsootr/database'
import { decode, encode } from './encode'

const ms = (ttl: Duration) => Math.max(1, Math.round(parseDuration(ttl)))
const expiry = (ttl: Duration | undefined) =>
  ttl === undefined ? sql`null` : sql`now() + ${ms(ttl)} * interval '1 ms'`
/** A text[] from a list (Bun.sql does not bind JS arrays as Postgres arrays). */
const textArray = (items: readonly string[]) => sql`array(select jsonb_array_elements_text(${sql.json(items)}::jsonb))`

/**
 * Cache, locks and rate limits are not part of the caller's transaction (as with Redis): a rolled-back request
 * must still count its rate-limit hit, and a lock must be visible to other processes at once.
 */
const outside = <T>(db: Database, fn: () => Promise<T>): Promise<T> => db.withoutTransaction(fn)

/** `Cache` in the unlogged table `tsootr_cache`. Expired rows are ignored, and deleted by `pruneExpired()`. */
export class DatabaseCache extends Cache {
  constructor(
    private readonly db: Database,
    private readonly ownTags: readonly string[] = [],
  ) {
    super()
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await outside(this.db, () =>
      this.db.value<string>(
        sql`select value from tsootr_cache where key = ${key} and (expires_at is null or expires_at > now())`,
      ),
    )
    return decode<T>(raw)
  }

  async set(key: string, value: unknown, ttl?: Duration): Promise<void> {
    await outside(this.db, () =>
      this.db.exec(sql`
        insert into tsootr_cache as c (key, value, tags, expires_at)
        values (${key}, ${encode(value)}, ${textArray(this.ownTags)}, ${expiry(ttl)})
        on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at,
          tags = array(select distinct unnest(c.tags || excluded.tags))`),
    )
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined
  }

  async forget(key: string): Promise<void> {
    await outside(this.db, () => this.db.exec(sql`delete from tsootr_cache where key = ${key}`))
  }

  /** One statement, so concurrent increments never lose a count; `ttl` applies when the key is (re)created. */
  async increment(key: string, by = 1, ttl?: Duration): Promise<number> {
    const value = await outside(this.db, () =>
      this.db.value<string>(sql`
        insert into tsootr_cache as c (key, value, tags, expires_at)
        values (${key}, ${String(by)}, ${textArray(this.ownTags)}, ${expiry(ttl)})
        on conflict (key) do update set
          value = case when c.expires_at <= now() or c.value !~ '^-?[0-9]+$' then excluded.value
                       else (c.value::bigint + ${by})::text end,
          expires_at = case when c.expires_at <= now() then excluded.expires_at else c.expires_at end,
          tags = array(select distinct unnest(c.tags || excluded.tags))
        returning value`),
    )
    return Number(value)
  }

  async flush(): Promise<void> {
    const where: SqlFragment<unknown> = this.ownTags.length ? sql`where tags && ${textArray(this.ownTags)}` : sql.empty
    await outside(this.db, () => this.db.exec(sql`delete from tsootr_cache ${where}`))
  }

  tags(tags: readonly string[]): Cache {
    return new DatabaseCache(this.db, tags)
  }
}

/** `Lock` as rows of `tsootr_locks`: taken when absent or expired, released only by its owner's token. */
export class DatabaseLock extends Lock {
  constructor(private readonly db: Database) {
    super()
  }

  async acquire(key: string, ttl: Duration): Promise<LockHandle | null> {
    const token = crypto.randomUUID()
    const got = await outside(this.db, () =>
      this.db.value<string>(sql`
        insert into tsootr_locks as l (key, token, expires_at) values (${key}, ${token}, ${expiry(ttl)})
        on conflict (key) do update set token = excluded.token, expires_at = excluded.expires_at
          where l.expires_at <= now()
        returning token`),
    )
    if (got !== token) return null
    return {
      key,
      token,
      release: async () => {
        await outside(this.db, () =>
          this.db.exec(sql`delete from tsootr_locks where key = ${key} and token = ${token}`),
        )
      },
    }
  }
}

/**
 * Sliding-window `RateLimiter`: one row per key holding the hit times (µs) of the window, updated in one
 * statement, so concurrent hits never exceed the limit. Each hit's time carries random µs, so it is recognisable.
 */
export class DatabaseRateLimiter extends RateLimiter {
  constructor(private readonly db: Database) {
    super()
  }

  async hit(key: string, limit: RateLimit): Promise<RateLimitResult> {
    const { max, windowMs } = parseRate(limit)
    const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000)
    const windowUs = windowMs * 1000
    // one statement, under the row lock: the window is pruned, the hit appended only when under `max`, and the
    // decision stored with it, so concurrent hits are decided one at a time
    const row = await outside(this.db, () =>
      this.db.one<{ hits: (bigint | string)[]; allowed: boolean }>(sql`
        insert into tsootr_rate_limits as r (key, hits, expires_at, allowed)
        values (${key}, array[${stamp}::bigint], now() + ${windowMs} * interval '1 ms', ${max} > 0)
        on conflict (key) do update set
          hits = (
            select case when count(*) < ${max} then coalesce(array_agg(h order by h), '{}') || ${stamp}::bigint
                        else coalesce(array_agg(h order by h), '{}') end
            from unnest(r.hits) h where h > ${stamp - windowUs}),
          allowed = (select count(*) < ${max} from unnest(r.hits) h where h > ${stamp - windowUs}),
          expires_at = excluded.expires_at
        returning hits, allowed`),
    )
    const hits = row.hits.map(Number)
    const allowed = row.allowed
    const oldest = hits[0] ?? stamp
    return {
      allowed,
      remaining: Math.max(0, max - hits.length),
      retryAfter: allowed ? 0 : Math.ceil((oldest + windowUs - stamp) / 1_000_000),
    }
  }

  async reset(key: string): Promise<void> {
    await outside(this.db, () => this.db.exec(sql`delete from tsootr_rate_limits where key = ${key}`))
  }
}

/** `SessionStore` in `tsootr_sessions` (a logged table: sessions survive a database crash). */
export class DatabaseSessionStore extends SessionStore {
  constructor(private readonly db: Database) {
    super()
  }

  async read(id: string): Promise<SessionData | undefined> {
    const raw = await outside(this.db, () =>
      this.db.value<string>(sql`select data from tsootr_sessions where id = ${id} and expires_at > now()`),
    )
    return decode<SessionData>(raw)
  }

  async write(id: string, data: SessionData, ttl: Duration): Promise<void> {
    await outside(this.db, () =>
      this.db.exec(sql`
        insert into tsootr_sessions (id, data, expires_at) values (${id}, ${encode(data)}, ${expiry(ttl)})
        on conflict (id) do update set data = excluded.data, expires_at = excluded.expires_at`),
    )
  }

  async destroy(id: string): Promise<void> {
    await outside(this.db, () => this.db.exec(sql`delete from tsootr_sessions where id = ${id}`))
  }
}

/** Delete expired cache entries, locks, rate-limit windows and sessions (`tsootr cache:prune`; schedule it hourly). */
export async function pruneExpired(db: Database): Promise<number> {
  return outside(db, async () => {
    let deleted = 0
    for (const table of ['tsootr_cache', 'tsootr_locks', 'tsootr_rate_limits', 'tsootr_sessions'])
      deleted += await db.exec(sql`delete from ${sql.ident(table)} where expires_at <= now()`)
    return deleted
  })
}
