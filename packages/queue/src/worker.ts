import { hostname } from 'node:os'
import { type Application, createContext, Logger, Metrics, Tracer, ValidationError } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { sql } from '@tsootr/database'
import { type Envelope, retryDelay } from './envelope'
import type { JobContext } from './job'
import type { Queue } from './queue'

export type WorkerOptions = {
  /** The queues to claim from (RFC 0006 §5: routing between kits is by queue). Default `['default']`. */
  queues?: string[]
  /** Jobs run at the same time. Default 1. */
  concurrency?: number
  /**
   * How often an idle worker looks for jobs. Default 1 s; RFC 0006 §5 asks for at most 5 s. (Bun.sql cannot
   * LISTEN yet, so workers poll; dispatches still NOTIFY for kits that listen.)
   */
  pollMs?: number
}

type Claimed = { id: string; attempt: number; envelope: Envelope }

/** How long past its timeout a reservation is considered abandoned (RFC 0006 §5). */
const STALE_GRACE_MS = 30_000

/**
 * Runs jobs (RFC 0006 §5): claims one row at a time with `FOR UPDATE SKIP LOCKED`, runs it in its own Context
 * under its timeout, then deletes it, schedules a retry with backoff, or moves it to `tsootr_failed_jobs`.
 * Reservations of crashed workers are released by any worker. `stop()` lets running jobs finish.
 */
export class Worker {
  /** `reserved_by`: host, pid and a random suffix. */
  readonly id = `${hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`
  private readonly queues: string[]
  private readonly concurrency: number
  private readonly pollMs: number
  private readonly active = new Set<Promise<void>>()
  private running = false
  private loop?: Promise<void>
  private wake?: () => void
  private lastSweep = 0

  constructor(
    private readonly app: Application,
    private readonly queue: Queue,
    options: WorkerOptions = {},
    private readonly log: Logger = Logger.null(),
  ) {
    this.queues = options.queues?.length ? options.queues : ['default']
    this.concurrency = Math.max(1, options.concurrency ?? 1)
    this.pollMs = Math.min(options.pollMs ?? 1000, 5000)
  }

  get isRunning(): boolean {
    return this.running
  }

  /** Start claiming in the background (returns at once). */
  start(): this {
    if (this.running) return this
    this.running = true
    this.loop = this.run()
    this.log.info('queue.worker.started', { worker: this.id, queues: this.queues, concurrency: this.concurrency })
    return this
  }

  /** Stop claiming and wait for running jobs (up to `timeoutMs`); unfinished ones are released once stale. */
  async stop(timeoutMs = 30_000): Promise<void> {
    if (!this.running) return
    this.running = false
    this.wake?.()
    const done = Promise.allSettled([this.loop, ...this.active])
    const finished = await Promise.race([done.then(() => true), Bun.sleep(timeoutMs).then(() => false)])
    if (!finished) this.log.warn('queue.worker.shutdown_timeout', { worker: this.id, running: this.active.size })
    this.log.info('queue.worker.stopped', { worker: this.id })
  }

  /** Run jobs until none is ready, then return how many ran (tests, `queue:work --once`). */
  async drain(): Promise<number> {
    let ran = 0
    await this.releaseStale()
    for (let job = await this.claim(); job; job = await this.claim()) {
      await this.process(job)
      ran++
    }
    return ran
  }

  private async run(): Promise<void> {
    let failures = 0
    while (this.running) {
      try {
        if (Date.now() - this.lastSweep > STALE_GRACE_MS / 2) await this.releaseStale()
        let claimed = 0
        while (this.running && this.active.size < this.concurrency) {
          const job = await this.claim()
          if (!job) break
          claimed++
          const p: Promise<void> = this.process(job).finally(() => {
            this.active.delete(p)
            this.wake?.()
          })
          this.active.add(p)
        }
        failures = 0
        // full: wait for a free slot; idle: wait for the next poll (either way `stop()` wakes us)
        if (this.running && (claimed === 0 || this.active.size >= this.concurrency))
          await this.pause(this.active.size >= this.concurrency ? 60_000 : this.pollMs)
      } catch (error) {
        if (!this.running) break
        failures++
        const retryInMs = Math.min(30_000, 250 * 2 ** failures)
        this.log.warn('queue.worker.claim_failed', { worker: this.id, error, retryInMs })
        await this.pause(retryInMs)
      }
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        resolve()
      }
      this.wake = done
    })
  }

  /** RFC 0006 §5, claim: one ready job of our queues, reserved by this worker, its attempt counted. */
  private async claim(): Promise<Claimed | null> {
    return this.queue.db.withoutTransaction(() =>
      this.queue.db.maybeOne<Claimed>(sql`
        update tsootr_jobs set reserved_at = now(), reserved_by = ${this.id}, attempt = attempt + 1
        where id = (
          select id from tsootr_jobs
          where queue in (${sql.join(this.queues)}) and reserved_at is null and available_at <= now()
          order by available_at, id
          for update skip locked
          limit 1
        ) returning id, attempt, envelope`),
    )
  }

  /** Run one claimed job, then settle it. Never throws: the outcome is in the table and the log. */
  private async process(claimed: Claimed): Promise<void> {
    const envelope: Envelope = { ...claimed.envelope, attempt: claimed.attempt }
    const started = performance.now()
    const def = this.queue.find(envelope.name)
    if (!def) {
      const error = new Error(`queue.unknown_job: no job named "${envelope.name}" is registered in this worker`)
      await this.fail(envelope, error)
      return
    }
    const timeoutMs = envelope.timeout_ms ?? def.timeoutMs
    const abort = new AbortController()
    const base = createContext(this.app, {
      kind: 'job',
      signal: abort.signal,
      locale: envelope.meta?.locale,
      log: this.log.child({ jobId: envelope.id, job: envelope.name, attempt: envelope.attempt }),
    })
    const ctx = Object.assign(base, { job: envelope }) as JobContext
    let timer: Timer | undefined
    let outcome: 'success' | 'retry' | 'failed' = 'success'
    try {
      const tracer = this.app.resolve(Tracer)
      const work = runInContext({ app: this.app, scope: ctx.scope, requestId: ctx.id, locale: ctx.locale }, () =>
        tracer.span(
          `process ${envelope.name}`,
          {
            kind: 'consumer',
            parent: envelope.meta?.traceparent, // RFC 0006 §7: continue the dispatcher's trace
            attributes: {
              'job.name': envelope.name,
              'job.queue': envelope.queue,
              'job.attempt': envelope.attempt,
            },
          },
          async () => {
            const payload = def.payload ? def.payload.parse(envelope.payload) : envelope.payload
            await def.handle(ctx, payload as never)
          },
        ),
      )
      const expire = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort()
          reject(new Error(`queue.job_timeout: ${envelope.name} ran longer than ${timeoutMs} ms`))
        }, timeoutMs)
      })
      await Promise.race([work, expire])
      await this.settle(sql`delete from tsootr_jobs where id = ${envelope.id}`)
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error(String(caught))
      // a payload that does not match its schema will not match next time either
      const permanent = caught instanceof ValidationError
      outcome = !permanent && envelope.attempt < envelope.max_attempts ? 'retry' : 'failed'
      if (outcome === 'retry') await this.retry(envelope, error)
      else await this.fail(envelope, error, ctx)
    } finally {
      clearTimeout(timer)
      await ctx.scope.dispose()
      const ms = Math.round(performance.now() - started)
      this.log.info('queue.job', { job: envelope.name, id: envelope.id, attempt: envelope.attempt, outcome, ms })
      // OpenTelemetry messaging conventions, plus the job name and outcome
      this.app.resolve(Metrics).record('messaging.process.duration', ms / 1000, {
        'messaging.system': 'tsootr',
        'messaging.destination.name': envelope.queue,
        'tsootr.job.name': envelope.name,
        'tsootr.job.outcome': outcome,
      })
    }
  }

  private settle(query: ReturnType<typeof sql>): Promise<number> {
    return this.queue.db.withoutTransaction(() => this.queue.db.exec(query))
  }

  /** RFC 0006 §5: release the row with `available_at = now() + delay`. */
  private async retry(envelope: Envelope, error: Error): Promise<void> {
    const delay = retryDelay(envelope.backoff, envelope.attempt)
    await this.settle(sql`
      update tsootr_jobs
      set reserved_at = null, reserved_by = null, last_error = ${error.message},
          available_at = now() + ${delay} * interval '1 millisecond'
      where id = ${envelope.id}`)
  }

  /** RFC 0006 §5: move the row to `tsootr_failed_jobs` in one transaction, then call the job's `failed` hook. */
  private async fail(envelope: Envelope, error: Error, ctx?: JobContext): Promise<void> {
    const db = this.queue.db
    await db.withoutTransaction(() =>
      db.transaction(async () => {
        await db.exec(sql`
          insert into tsootr_failed_jobs (id, queue, name, envelope, error)
          values (${envelope.id}, ${envelope.queue}, ${envelope.name}, ${sql.json(envelope)}::jsonb,
                  ${error.stack ?? error.message})
          on conflict (id) do update set envelope = excluded.envelope, error = excluded.error, failed_at = now()`)
        await db.exec(sql`delete from tsootr_jobs where id = ${envelope.id}`)
      }),
    )
    this.log.error('queue.job_failed', { job: envelope.name, id: envelope.id, attempt: envelope.attempt, error })
    const def = this.queue.find(envelope.name)
    if (!def?.failed || !ctx) return
    try {
      const payload = def.payload ? def.payload.parse(envelope.payload) : envelope.payload
      await runInContext({ app: this.app, scope: ctx.scope }, () => def.failed?.(ctx, payload as never, error))
    } catch (hookError) {
      this.log.error('queue.failed_hook_failed', { job: envelope.name, id: envelope.id, error: hookError })
    }
  }

  /**
   * RFC 0006 §5, stale reservations: a job reserved longer than its timeout plus 30 s belongs to a worker that died.
   * It counts as a failed attempt: retried now, or moved to the failed table when it has no attempts left.
   */
  async releaseStale(): Promise<number> {
    this.lastSweep = Date.now()
    const reason = 'queue.stale_reservation: the worker stopped before the job finished'
    const rows = await this.queue.db.withoutTransaction(() =>
      this.queue.db.many<{ id: string }>(sql`
        with stale as (
          select id from tsootr_jobs
          where reserved_at < now()
            - (coalesce((envelope->>'timeout_ms')::bigint, 60000) + ${STALE_GRACE_MS}) * interval '1 millisecond'
          for update skip locked),
        dead as (
          delete from tsootr_jobs j using stale
          where j.id = stale.id and j.attempt >= coalesce((j.envelope->>'max_attempts')::int, 1)
          returning j.*),
        moved as (
          insert into tsootr_failed_jobs (id, queue, name, envelope, error)
          select id, queue, name, jsonb_set(envelope, '{attempt}', to_jsonb(attempt)), ${reason} from dead
          on conflict (id) do nothing
          returning id),
        released as (
          update tsootr_jobs j
          set reserved_at = null, reserved_by = null, last_error = ${reason}, available_at = now()
          from stale
          where j.id = stale.id and j.attempt < coalesce((j.envelope->>'max_attempts')::int, 1)
          returning j.id)
        select id from released union all select id from moved`),
    )
    if (rows.length) this.log.warn('queue.stale_released', { count: rows.length })
    return rows.length
  }
}
