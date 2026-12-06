-- @tsootr/auth: API tokens, TOTP second factor, one-time codes.
-- tsootr:up
create table tsootr_access_tokens (
  id            text primary key,
  user_id       text not null,
  name          text not null,
  token_hash    text not null,
  abilities     jsonb not null default '["*"]',
  last_used_at  timestamptz,
  expires_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index tsootr_access_tokens_user on tsootr_access_tokens (user_id);

-- one row per user: the secret (encrypted with the app key), when it was confirmed, the hashes of the unused
-- recovery codes, and the last time step accepted (a code is never accepted twice)
create table tsootr_two_factor (
  user_id         text primary key,
  secret          text not null,
  confirmed_at    timestamptz,
  recovery_codes  jsonb not null default '[]',
  last_counter    bigint not null default 0,
  created_at      timestamptz not null default now()
);

-- codes only as an HMAC under the app key; a new code for the same destination and purpose consumes the older ones
create table tsootr_otp_codes (
  id           text primary key,
  purpose      text not null,
  destination  text not null,
  code_hash    text not null,
  attempts     integer not null default 0,
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index tsootr_otp_codes_active on tsootr_otp_codes (destination, purpose, created_at desc)
  where consumed_at is null;

-- tsootr:down
drop table tsootr_otp_codes;
drop table tsootr_two_factor;
drop table tsootr_access_tokens;
