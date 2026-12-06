-- @tsootr/cache: the Postgres drivers of Cache, Lock, RateLimiter and SessionStore (ADR-0002: Postgres first).
-- Cache, locks and rate limits are unlogged: fast, and losing them in a crash costs nothing. Sessions are logged.
-- tsootr:up
create unlogged table tsootr_cache (
  key         text primary key,
  value       text not null,
  tags        text[] not null default '{}',
  expires_at  timestamptz
);
create index tsootr_cache_tags on tsootr_cache using gin (tags);
create index tsootr_cache_expires on tsootr_cache (expires_at) where expires_at is not null;

create unlogged table tsootr_locks (
  key         text primary key,
  token       text not null,
  expires_at  timestamptz not null
);

create unlogged table tsootr_rate_limits (
  key         text primary key,
  hits        bigint[] not null,
  expires_at  timestamptz not null
);

create table tsootr_sessions (
  id          text primary key,
  data        text not null,
  expires_at  timestamptz not null
);
create index tsootr_sessions_expires on tsootr_sessions (expires_at);

-- tsootr:down
drop table tsootr_sessions;
drop table tsootr_rate_limits;
drop table tsootr_locks;
drop table tsootr_cache;
