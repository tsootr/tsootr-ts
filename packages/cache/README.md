# @tsootr/cache

Shared drivers for core's `Cache`, `Lock`, `RateLimiter` and `SessionStore`:
- **On Postgres by default** ([ADR-0002](../../../docs/decisions/ADR-0002-postgres-first.md)), so the database you
  already run is enough.
- **On Redis optionally.** These drivers use Bun's built-in client, with no dependency, and also cover `PubSub`.

The same contract tests run against every driver, so you can switch drivers without changing behaviour.

```ts
// config/cache.ts, listed in config/index.ts
export default (env: Env) => ({
  driver: 'database',            // 'database' (default) | 'redis' | 'memory'
  // sessions: 'database',       // default: same as driver
  // redis: { url: env.REDIS_URL, prefix: 'shop:' },
}) satisfies CacheConfig

// app code: through the contracts, whatever the driver
const rates = await ctx.get(Cache).remember('fx:MGA', '10m', () => fx.latest('MGA'))
await ctx.get(RateLimiter).enforce(`otp:${phone}`, '3/10min')   // 429 with Retry-After when exceeded
await ctx.get(Lock).run(`payout:${operatorId}`, { ttl: '30s', wait: '5s' }, () => payouts.release(operatorId))
```

| Driver | Where | Notes |
|---|---|---|
| `DatabaseCache` | `tsootr_cache` (unlogged) | Atomic `increment`. Tags are a `text[]` with a GIN index |
| `DatabaseLock` | `tsootr_locks` (unlogged) | Taken when the key is absent or expired. Only its owner's token can release it |
| `DatabaseRateLimiter` | `tsootr_rate_limits` (unlogged) | Sliding window in one statement, so concurrent hits never exceed the limit |
| `DatabaseSessionStore` | `tsootr_sessions` (logged) | Sessions survive a database crash |
| `RedisCache`, `RedisLock`, `RedisRateLimiter`, `RedisSessionStore`, `RedisPubSub` | Keys under `redis.prefix` | Lua scripts for the atomic parts. `RedisPubSub` reaches every process |

**Transactions:** cache, lock and rate-limit writes never join the caller's transaction, as with Redis. A
rolled-back request still counts its rate-limit hit.

**Expiry:** expired rows are ignored at once and deleted by `pruneExpired(db)`. Run `tsootr cache:prune` hourly,
for example from a schedule: `s.call('cache.prune', (ctx) => pruneExpired(ctx.get(Database))).hourly()`.

**Commands:** `cache:clear`, `cache:prune`.

**Migration:** `00000000_000002_tsootr_cache` (module `cache`).
