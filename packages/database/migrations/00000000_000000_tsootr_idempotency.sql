-- Framework table for db.idempotent(): the first result of an operation, replayed on repeats.
-- tsootr:up
create table tsootr_idempotency (
  scope text not null,
  key text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (scope, key)
);

-- tsootr:down
drop table tsootr_idempotency;
