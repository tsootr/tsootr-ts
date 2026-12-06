-- tsootr:up
create table orders (
  id           uuid primary key,
  ref          text not null unique,
  product_id   uuid not null references products (id),
  product_name text not null,
  quantity     integer not null check (quantity > 0),
  total        bigint not null,
  currency     char(3) not null,
  name         text not null,
  phone        text not null,
  email        text,
  status       text not null default 'pending',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index orders_pending on orders (created_at) where status = 'pending';

-- tsootr:down
drop table orders;
