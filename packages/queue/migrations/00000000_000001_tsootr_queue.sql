-- RFC 0006 §3: the queue tables. Every kit ships this migration with the same id, so it is applied once.
-- tsootr:up
create table tsootr_jobs (
  id            text primary key,
  queue         text not null,
  name          text not null,
  envelope      jsonb not null,
  attempt       integer not null default 0,
  available_at  timestamptz not null default now(),
  reserved_at   timestamptz,
  reserved_by   text,
  unique_key    text unique,
  last_error    text,
  created_at    timestamptz not null default now()
);
create index tsootr_jobs_claim on tsootr_jobs (queue, available_at) where reserved_at is null;

create table tsootr_failed_jobs (
  id         text primary key,
  queue      text not null,
  name       text not null,
  envelope   jsonb not null,
  error      text not null,
  failed_at  timestamptz not null default now()
);

-- tsootr:down
drop table tsootr_failed_jobs;
drop table tsootr_jobs;
