-- tsootr:up
create table invoices (
  id          uuid primary key,
  number      text unique,
  customer_id uuid not null references customers (id),
  currency    char(3) not null,
  status      text not null default 'draft',
  issued_on   date,
  due_on      date,
  total       bigint not null,
  reminded_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index invoices_overdue on invoices (due_on) where status = 'sent' and reminded_at is null;

create table invoice_lines (
  id          uuid primary key,
  invoice_id  uuid not null references invoices (id) on delete cascade,
  position    integer not null,
  description text not null,
  quantity    integer not null check (quantity > 0),
  unit_price  bigint not null check (unit_price >= 0)
);
create index invoice_lines_invoice on invoice_lines (invoice_id, position);

-- Invoice numbers run 1, 2, 3… per year with no gap (tax rules in many countries ask for it): the counter is taken
-- in the transaction that sends the invoice, so a failed send gives its number back.
create table invoice_numbers (
  year integer primary key,
  last integer not null
);

-- tsootr:down
drop table invoice_numbers;
drop table invoice_lines;
drop table invoices;
