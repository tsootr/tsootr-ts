# @tsootr/database

PostgreSQL on Bun.sql, SQL first. It provides:
- typed tables, and the `sql` tag for everything else;
- ambient transactions, savepoints and advisory locks;
- a single-table query builder and repositories;
- plain SQL migrations shared by every kit (RFC 0005);
- factories, seeders and encrypted columns.

There is no ORM: relations are loaded with `preload`, and joins are written in SQL.

```ts
// modules/invoices/tables.ts
export const invoices = table('invoices', {
  id: id(),                                         // a UUIDv7
  number: text().nullable(),
  customerId: uuid(),
  currency: currency(),
  total: amount(),                                  // minor units, a bigint
  status: text().oneOf(InvoiceStatus.values).default('draft'),
  ...timestamps(),
})
export type Invoice = Row<typeof invoices>

// modules/invoices/repositories.ts
export class InvoiceRepository extends Repository(invoices) {
  overdue(today: string) {
    return this.where({ status: 'sent', dueOn: lt(today) }).orderBy('dueOn').all()
  }
}

// in a handler: everything in the callback commits or rolls back together, the queue's dispatches too
await ctx.get(Database).transaction(async () => {
  const invoice = await invoices.create({ customerId, currency: 'KES', total: 0n })
  await lines.createMany(rows.map((r) => ({ ...r, invoiceId: invoice.id })))
})
await db.many(sql`select * from invoices where total > ${min} and status = any(${statuses})`)
```

| | |
|---|---|
| Columns | `id()`, `uuid()`, `text()`, `varchar(n)`, `integer()`, `bigint()`, `numeric()`, `boolean()`, `date()`, `timestamp()`, `jsonb<T>()`, `amount()`, `currency()`, `shortCode('ORD')`, `translated()`; `timestamps()`, `softDeletes()`; `.nullable()`, `.default()`, `.oneOf()`, `.encrypted()`, `.hidden()` |
| `Database` | `one`, `many`, `maybeOne`, `value`, `transaction(fn, { isolation, retry })`, `advisoryLock(key, fn)`, `afterCommit` |
| `Repository(table)` | `find`, `findOrFail`, `findBy`, `all`, `count`, `create`, `createMany`, `update`, `upsert`, `delete` (soft when the table has `softDeletes()`), `lockForUpdate`, `paginate`, `transition(id, column, machine, to, fn?)` |
| `Query` | `where`, `orWhere`, `whereSql`, `orderBy`, `limit`, `offset`, `lockForUpdate({ skipLocked })`, `all`, `first`, `count`, `paginate` |
| Operators | `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `between`, `inList`, `notInList`, `like`, `notLike` (`{ ignoreCase }`), `isNull`, `isNotNull`, `not` |
| Groups | `where((q) => q.where(…).orWhere(…))`: conditions in parentheses, in `where()` or `orWhere()` |
| `preload`, `belongsTo`, `hasMany` | Relations in one query each, no N+1 |
| `factory`, `seeder` | Test data and seeds: `Factory.create(overrides)`, `createMany(n)` |
| Errors | `UniqueViolationError`, `SerializationError` (retried by `transaction`), `RowCountError`, `QueryError` |

`created_at` and `updated_at` follow the app's `Clock`, so moving the clock in a test moves them too.

**Commands:**
- `db:migrate [--seed] [--force]`, `db:rollback`, `db:status [--json]`, `db:fresh` (not in production)
- `db:seed`, `db:shell`
- `db:diff [--sql]` (shows how the tables differ from the database; writes nothing). `make:migration <module> --from-tables` writes the migration
- `db:reencrypt` (after a key rotation)
- `make:migration <module> <name>`

**Migrations** are SQL files in `modules/<module>/migrations/`, split into `-- tsootr:up` and `-- tsootr:down`.
They run under an advisory lock and are checksummed. Mark one `-- tsootr:no-transaction` for `CREATE INDEX
CONCURRENTLY`.
