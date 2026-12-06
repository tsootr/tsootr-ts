-- @tsootr/notification: the in-app inbox (database channel) and one record per delivery.
-- tsootr:up
create table tsootr_notifications (
  id            text primary key,
  recipient_id  text not null,
  type          text not null,
  data          jsonb not null,
  read_at       timestamptz,
  created_at    timestamptz not null default now()
);
create index tsootr_notifications_inbox on tsootr_notifications (recipient_id, created_at desc);

create table tsootr_notification_deliveries (
  id            text primary key,
  recipient_id  text,
  type          text not null,
  channel       text not null,
  route         text not null,
  status        text not null check (status in ('queued', 'sent', 'manual', 'failed')),
  message       jsonb,
  provider_id   text,
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index tsootr_notification_deliveries_status on tsootr_notification_deliveries (status, created_at);

-- tsootr:down
drop table tsootr_notification_deliveries;
drop table tsootr_notifications;
