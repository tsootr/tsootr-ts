-- tsootr:up
create table customers (
  id         uuid primary key,
  name       text not null,
  email      text not null,
  phone      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- tsootr:down
drop table customers;
