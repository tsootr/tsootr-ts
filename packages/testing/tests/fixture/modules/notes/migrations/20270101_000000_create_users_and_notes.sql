-- tsootr:up
create table users (id uuid primary key, name text not null, email text unique, phone text unique,
  password_hash text, role text not null default 'member');
create table notes (id uuid primary key, user_id uuid references users (id), title text not null,
  created_at timestamptz not null);

-- tsootr:down
drop table notes;
drop table users;
