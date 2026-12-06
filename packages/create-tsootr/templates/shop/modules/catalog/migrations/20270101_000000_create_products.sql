-- tsootr:up
create table products (
  id          uuid primary key,
  slug        text not null unique,
  name        text not null,
  description text not null default '',
  price       bigint not null check (price >= 0),
  currency    char(3) not null,
  stock       integer not null default 0 check (stock >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- tsootr:down
drop table products;
