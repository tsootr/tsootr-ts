-- tsootr:up
create table todos (
  id          uuid primary key,
  title       text not null,
  done        boolean not null default false,
  due_on      date,
  reminded_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index todos_due on todos (due_on) where not done and reminded_at is null;

-- tsootr:down
drop table todos;
