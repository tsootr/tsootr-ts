-- The decision of the last hit, made under the row lock and returned by the same statement: deciding from the
-- stored timestamps instead let two concurrent hits with the same stamp both pass.
-- tsootr:up
alter table tsootr_rate_limits add column allowed boolean not null default true;

-- tsootr:down
alter table tsootr_rate_limits drop column allowed;
