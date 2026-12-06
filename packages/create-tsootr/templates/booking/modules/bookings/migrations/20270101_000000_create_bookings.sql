-- tsootr:up
create table services (
  id         uuid primary key,
  slug       text not null unique,
  name       text not null,
  minutes    integer not null check (minutes > 0),
  price      bigint not null check (price >= 0),
  currency   char(3) not null,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table bookings (
  id          uuid primary key,
  ref         text not null unique,
  service_id  uuid not null references services (id),
  starts_at   timestamptz not null,
  ends_at     timestamptz not null check (ends_at > starts_at),
  name        text not null,
  phone       text not null,
  email       text,
  status      text not null default 'confirmed',
  reminded_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index bookings_service_time on bookings (service_id, starts_at) where status = 'confirmed';

-- tsootr:down
drop table bookings;
drop table services;
