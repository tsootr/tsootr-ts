-- @tsootr/auth: several kinds of users (customers, operators, staff…) share the token and two-factor tables, told
-- apart by user_kind. Rows from before belong to the only kind, `user`.
-- tsootr:up
alter table tsootr_access_tokens add column user_kind text not null default 'user';
drop index tsootr_access_tokens_user;
create index tsootr_access_tokens_user on tsootr_access_tokens (user_kind, user_id);

alter table tsootr_two_factor add column user_kind text not null default 'user';
alter table tsootr_two_factor drop constraint tsootr_two_factor_pkey;
alter table tsootr_two_factor add primary key (user_kind, user_id);

-- tsootr:down
delete from tsootr_two_factor where user_kind <> 'user';
alter table tsootr_two_factor drop constraint tsootr_two_factor_pkey;
alter table tsootr_two_factor add primary key (user_id);
alter table tsootr_two_factor drop column user_kind;

delete from tsootr_access_tokens where user_kind <> 'user';
drop index tsootr_access_tokens_user;
create index tsootr_access_tokens_user on tsootr_access_tokens (user_id);
alter table tsootr_access_tokens drop column user_kind;
