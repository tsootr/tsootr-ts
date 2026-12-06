import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { Event, EventBus, inject, v } from '@tsootr/core'
import { sql } from '@tsootr/database'
import { defineJob, type JobContext, Queue, Worker } from '../src'
import { describeDb, queueApp } from './support'

const ran: { name: string; attempt: number; payload: unknown }[] = []
const failedHook: string[] = []
const record = (ctx: JobContext, payload: unknown) =>
  ran.push({ name: ctx.job.name, attempt: ctx.job.attempt, payload })

const echo = defineJob({
  name: 'conformance.echo',
  payload: v.object({ n: v.int() }),
  handle: (ctx, payload) => {
    record(ctx, payload)
  },
})
let failures = 0
const flaky = defineJob<{ id: string }>({
  name: 'conformance.flaky',
  backoff: { strategy: 'exponential', base_ms: 20, max_ms: 1000 },
  handle(ctx, payload) {
    record(ctx, payload)
    if (failures-- > 0) throw new Error('not yet')
  },
})
const broken = defineJob({
  name: 'conformance.broken',
  maxAttempts: 2,
  backoff: { strategy: 'fixed', base_ms: 0 },
  handle(ctx, payload: { id: string }) {
    record(ctx, payload)
    throw new Error('always')
  },
  failed: (_ctx, payload, error) => {
    failedHook.push(`${payload.id}: ${error.message}`)
  },
})
const slow = defineJob({
  name: 'conformance.slow',
  timeout: 30,
  maxAttempts: 1,
  async handle(ctx) {
    await Bun.sleep(200)
    ran.push({ name: 'slow finished', attempt: 0, payload: ctx.signal.aborted })
  },
})
const contextual = defineJob({
  name: 'conformance.context',
  handle(ctx) {
    ran.push({ name: ctx.kind, attempt: ctx.job.attempt, payload: { locale: ctx.locale, t: ctx.t('missing.key') } })
  },
})

class InvoicePaid extends Event<{ id: string }>('invoices.paid') {}
@inject()
class SendReceipt {
  handle(payload: { id: string }) {
    ran.push({ name: 'receipt', attempt: 0, payload })
  }
}

describeDb('the Postgres queue (RFC 0006 conformance)', () => {
  let t: Awaited<ReturnType<typeof queueApp>>
  let queue: Queue
  let worker: Worker
  const rows = async () => (await t.db.value<number>(sql`select count(*)::int from tsootr_jobs`)) ?? 0
  beforeAll(async () => {
    t = await queueApp({ jobs: [echo, flaky, broken, slow, contextual] as never[] })
    queue = t.app.resolve(Queue)
    worker = new Worker(t.app, queue)
    t.app.resolve(EventBus).listen(InvoicePaid, SendReceipt, { queued: true })
  })
  afterAll(() => t?.drop())
  beforeEach(async () => {
    await t.reset()
    ran.length = 0
    failedHook.length = 0
  })

  test('queue.roundtrip: a dispatched job runs exactly once, then its row is gone', async () => {
    const id = await queue.dispatch(echo, { n: 1 })
    expect(id).toMatch(/^[0-9A-Z]{26}$/)
    expect(await rows()).toBe(1)
    expect(await worker.drain()).toBe(1)
    expect(await worker.drain()).toBe(0)
    expect(ran).toEqual([{ name: 'conformance.echo', attempt: 1, payload: { n: 1 } }])
    expect(await rows()).toBe(0)
  })

  test('queue.retry: fails twice then succeeds; 3 runs with increasing available_at', async () => {
    failures = 2
    await queue.dispatch(flaky, { id: 'a' })
    const seen: Date[] = []
    for (let i = 0; i < 50 && ran.length < 3; i++) {
      await worker.drain()
      const at = await t.db.value<Date>(sql`select available_at from tsootr_jobs`)
      if (at && !seen.some((s) => s.getTime() === at.getTime())) seen.push(at)
      await Bun.sleep(25)
    }
    expect(ran.map((r) => r.attempt)).toEqual([1, 2, 3])
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(seen[1]?.getTime()).toBeGreaterThan(seen[0]?.getTime() ?? 0)
    expect(await rows()).toBe(0)
  })

  test('queue.failed: after max_attempts the job is in tsootr_failed_jobs; failed() is called once', async () => {
    await queue.dispatch(broken, { id: 'x' })
    await worker.drain()
    expect(ran.map((r) => r.attempt)).toEqual([1, 2])
    expect(failedHook).toEqual(['x: always'])
    const [failed] = await queue.failed()
    expect(failed).toMatchObject({ name: 'conformance.broken', queue: 'default', envelope: { attempt: 2 } })
    expect(failed?.error).toContain('always')
    expect(failed?.failedAt).toBeInstanceOf(Date)
    expect(await rows()).toBe(0)
  })

  test('queue.after_commit: a dispatch joins the transaction; rollback leaves no job, now: true does', async () => {
    await t.db
      .transaction(async () => {
        await queue.dispatch(echo, { n: 1 })
        await queue.dispatch(echo, { n: 2 }, { now: true })
        throw new Error('rollback')
      })
      .catch(() => {})
    expect(await t.db.many(sql`select envelope->'payload' as p from tsootr_jobs`)).toEqual([{ p: { n: 2 } }])
    await t.db.transaction(() => queue.dispatch(echo, { n: 3 }))
    expect(await rows()).toBe(2)
  })

  test('queue.unique: two dispatches with one unique_key make one row; the key is free once it ran', async () => {
    expect(await queue.dispatch(echo, { n: 1 }, { uniqueKey: 'nightly' })).not.toBeNull()
    expect(await queue.dispatch(echo, { n: 2 }, { uniqueKey: 'nightly' })).toBeNull()
    expect(await rows()).toBe(1)
    await worker.drain()
    expect(await queue.dispatch(echo, { n: 3 }, { uniqueKey: 'nightly' })).not.toBeNull()
  })

  test('delayed jobs wait; jobs of other queues are not claimed', async () => {
    await queue.dispatch(echo, { n: 1 }, { delay: '1h' })
    await queue.dispatch(echo, { n: 2 }, { queue: 'ai' })
    expect(await worker.drain()).toBe(0)
    expect(await new Worker(t.app, queue, { queues: ['ai'] }).drain()).toBe(1)
    expect(await queue.stats()).toEqual([{ queue: 'default', ready: 0, delayed: 1, reserved: 0, failed: 0 }])
  })

  test("a name dispatch uses the registered job's settings", async () => {
    const id = await queue.dispatch(broken.name, { id: 'by-name' })
    const envelope = await queue.db.value<{ max_attempts: number }>(
      sql`select envelope from tsootr_jobs where id = ${id}`,
    )
    expect(envelope?.max_attempts).toBe(broken.maxAttempts)
  })

  test("a name with no job in this worker (another kit's job) goes to the failed table", async () => {
    await queue.dispatch('billing.embed_invoice', { id: 1 })
    await worker.drain()
    expect((await queue.failed())[0]?.error).toContain('queue.unknown_job')
  })

  test('a timeout fails the attempt and aborts ctx.signal', async () => {
    await queue.dispatch(slow, undefined)
    await worker.drain()
    expect((await queue.failed())[0]?.error).toContain('queue.job_timeout')
    await Bun.sleep(250)
    expect(ran).toEqual([{ name: 'slow finished', attempt: 0, payload: true }])
  })

  test('jobs get a Context of kind job, with the dispatcher locale', async () => {
    await queue.dispatch(contextual, undefined, { meta: { locale: 'fr' } })
    await worker.drain()
    expect(ran).toEqual([{ name: 'job', attempt: 1, payload: { locale: 'fr', t: 'missing.key' } }])
  })

  test('SKIP LOCKED: two workers draining together run each job once', async () => {
    for (let n = 0; n < 20; n++) await queue.dispatch(echo, { n })
    const [a, b] = await Promise.all([worker.drain(), new Worker(t.app, queue).drain()])
    expect(a + b).toBe(20)
    expect(new Set(ran.map((r) => (r.payload as { n: number }).n)).size).toBe(20)
  })

  test('stale reservations: released for a retry, or failed when no attempts are left', async () => {
    await queue.dispatch(echo, { n: 1 })
    await queue.dispatch(broken, { id: 'y' })
    await t.db.exec(sql`
      update tsootr_jobs set reserved_at = now() - interval '10 minutes', reserved_by = 'dead',
        attempt = case when name = 'conformance.broken' then 2 else 1 end`)
    expect(await worker.releaseStale()).toBe(2)
    expect((await queue.failed()).map((f) => f.name)).toEqual(['conformance.broken'])
    await worker.drain()
    expect(ran).toEqual([{ name: 'conformance.echo', attempt: 2, payload: { n: 1 } }])
  })

  test('retry() and forget() for failed jobs', async () => {
    await queue.dispatch(broken, { id: 'z' })
    await worker.drain()
    const [failed] = await queue.failed()
    expect(await queue.retry([failed?.id as string])).toBe(1)
    expect(await t.db.value(sql`select envelope->'attempt' from tsootr_jobs`)).toBe(0)
    await worker.drain()
    expect(await queue.forget('all')).toBe(1)
    expect(await queue.failed()).toEqual([])
  })

  test('start()/stop(): the background loop picks up new jobs; stop() waits for them', async () => {
    const w = new Worker(t.app, queue, { pollMs: 20, concurrency: 2 }).start()
    await queue.dispatch(echo, { n: 7 })
    for (let i = 0; i < 100 && !ran.length; i++) await Bun.sleep(10)
    await w.stop()
    expect(ran).toEqual([{ name: 'conformance.echo', attempt: 1, payload: { n: 7 } }])
    expect(w.isRunning).toBe(false)
  })

  test('queued event listeners run as tsootr.queued_listener jobs', async () => {
    await t.app.resolve(EventBus).emit(InvoicePaid, { id: 'inv_9' })
    for (let i = 0; i < 50 && !(await rows()); i++) await Bun.sleep(5) // dispatched after the emitter's task
    await worker.drain()
    expect(ran).toEqual([{ name: 'receipt', attempt: 0, payload: { id: 'inv_9' } }])
  })
})
