# @tsootr/queue

Background jobs on PostgreSQL ([RFC 0006](../../../spec/rfcs/0006-jobs-queue.md)), with no Redis needed. Jobs
have language-neutral names, so a worker written in another kit can run them. A dispatch joins the caller's
transaction. Workers claim jobs with `FOR UPDATE SKIP LOCKED` and retry with backoff, and jobs that keep failing
move to a failed table. The package also runs queued event listeners and the scheduler (one leader per cluster).

```ts
// modules/invoices/jobs/send-reminder.ts
export const sendReminder = defineJob({
  name: 'invoices.send_reminder',            // <module>.<verb_noun>: the cross-language contract
  payload: v.object({ invoiceId: v.string() }),
  maxAttempts: 5,
  async handle(ctx, { invoiceId }) {
    const invoice = await ctx.get(InvoiceRepository).findOrFail(invoiceId)
    await ctx.get(Mailer).send(reminderMail(invoice, ctx.job.attempt))
  },
})

// in a handler: the job exists only if the transaction commits
await db.transaction(async () => {
  const invoice = await invoices.create(input)
  await ctx.get(Queue).dispatch(sendReminder, { invoiceId: invoice.id }, { delay: '3d' })
})

// modules/invoices/schedule.ts
export default schedule((s) => {
  s.job(sendOverdueDigest).dailyAt('08:00').timezone('Africa/Nairobi')
})

// config/queue.ts, listed in config/index.ts
export default (_env: Env) =>
  ({ jobs: [sendReminder, sendOverdueDigest], schedule: [invoicesSchedule] }) satisfies QueueConfig
```

| | |
|---|---|
| `defineJob({ name, payload?, queue?, maxAttempts?, backoff?, timeout?, handle, failed? })` | `handle(ctx, payload)`: `ctx` is a `JobContext` (`ctx.job` is the envelope, `ctx.signal` aborts on timeout). `failed(ctx, payload, error)` runs once, after the last attempt |
| `queue.dispatch(job \| name, payload, { delay?, at?, queue?, maxAttempts?, uniqueKey?, now?, meta? })` | Resolves to the job id (a ULID), or `null` when `uniqueKey` is already held. Joins the current transaction unless `now: true`. A plain name queues a job that another kit runs |
| `queue.stats()`, `failed()`, `retry(ids \| 'all')`, `forget(ids \| 'all')` | Inspect and repair |
| `new Worker(app, queue, { queues?, concurrency?, pollMs? })` | `start()`, `stop(timeoutMs)`, `drain()` (run the ready jobs, then return), `releaseStale()` |
| `schedule((s) => …)` | `s.job(job, payload?)`, `s.call(name, (ctx) => …)`; then `cron()`, `everyMinute()` … `monthlyOn()`, `weekdays()`, `between()`, `when()`, `environments()`, `timezone()`, `allowOverlap()`, `as(name)` |
| `Scheduler` | `runDue(now?)`, `next(entry)`, `start()`/`stop()`. Only the holder of the `tsootr:scheduler` advisory lock fires jobs and tasks. A job entry stays unique while it waits or runs. A task is skipped while it is still running |
| `QueueFake` | `app.swap(Queue, new QueueFake())`; `assertDispatched(job, (payload) => …)`, `assertNotDispatched`, `assertCount`, `of(job)`, `run(app, job)` |
| `bus.listen(E, L, { queued: true })` | Runs as the job `tsootr.queued_listener`. The listener must also be registered in the worker process |

**Commands:**
- `queue:work [--queue=a,b] [--concurrency=N] [--once]`
- `queue:failed [--json]`
- `queue:retry <id|--all>`
- `schedule:run`
- `schedule:list [--json]`
- `make:job <module> <Name>`

**Migration:** the tables ship as migration `00000000_000001_tsootr_queue` (module `queue`). Every kit uses the same
id, so `tsootr db:migrate` applies it only once.

**Delivery and polling:** delivery is at least once, so keep jobs idempotent. Workers poll every second, because
Bun.sql cannot `LISTEN` yet. Dispatches still send `NOTIFY` for kits that listen.
