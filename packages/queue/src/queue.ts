import { Clock, type Duration, Logger, parseDuration, type Tracer, TsootrError } from '@tsootr/core'
import { currentContext } from '@tsootr/core/internal'
import { type Database, sql } from '@tsootr/database'
import {
  checkJobName,
  checkQueueName,
  DEFAULT_BACKOFF,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TIMEOUT_MS,
  type Envelope,
  ulid,
} from './envelope'
import type { JobDefinition } from './job'

/** How one dispatch differs from the job's defaults. */
export type DispatchOptions = {
  /** Run no earlier than this from now. */
  delay?: Duration
  /** Run no earlier than this instant. */
  at?: Date
  queue?: string
  maxAttempts?: number
  /** While a job with this key waits or runs, another dispatch with it is a no-op (resolves to null). */
  uniqueKey?: string
  /**
   * Insert outside the current transaction (RFC 0006 §4). By default a dispatch inside a transaction joins it, so
   * the job exists only if the transaction commits. Rarely right: the job may run before its data is committed.
   */
  now?: boolean
  /** Extra envelope `meta` (tenant, …); `traceparent`, `locale` and `origin` are filled in. */
  meta?: Record<string, unknown>
}

/** A row of `tsootr_failed_jobs`. */
export type FailedJob = { id: string; queue: string; name: string; envelope: Envelope; error: string; failedAt: Date }

/** Counts per queue for `queue:failed` and health checks. */
export type QueueStats = { queue: string; ready: number; delayed: number; reserved: number; failed: number }

/**
 * The Postgres queue (RFC 0006): jobs are rows of `tsootr_jobs`, claimed with `FOR UPDATE SKIP LOCKED`.
 * Bound by `QueueProvider`; jobs listed in `queue.jobs` are registered at boot.
 *
 * ```ts
 * const queue = ctx.get(Queue)
 * await db.transaction(async () => {
 *   const invoice = await invoices.create(input)
 *   await queue.dispatch(sendReminder, { invoiceId: invoice.id }, { delay: '3d' }) // only if the tx commits
 * })
 * ```
 */
export class Queue {
  private readonly jobs = new Map<string, JobDefinition<never>>()

  constructor(
    readonly db: Database,
    private readonly clock: Clock = new Clock(),
    private readonly log: Logger = Logger.null(),
    private readonly tracer?: Tracer,
  ) {}

  /** Make jobs runnable by this process's workers. Two different jobs with one name is an error. */
  register(...jobs: JobDefinition<never>[]): this {
    for (const job of jobs) {
      const known = this.jobs.get(job.name)
      if (known && known !== job)
        throw new TsootrError('queue.duplicate_job', `Two jobs are named "${job.name}": job names must be unique`)
      this.jobs.set(job.name, job)
    }
    return this
  }

  /** The registered job with this name. */
  find(name: string): JobDefinition<unknown> | undefined {
    return this.jobs.get(name) as JobDefinition<unknown> | undefined
  }

  /** Every registered job, in registration order. */
  registered(): JobDefinition<unknown>[] {
    return [...this.jobs.values()] as JobDefinition<unknown>[]
  }

  /**
   * Queue a job. Resolves to its id, or null when `uniqueKey` is already held. A name instead of a definition
   * queues a job that another kit's worker runs (RFC 0006 §5: routing is by queue), with the default settings.
   */
  async dispatch<P>(job: JobDefinition<P> | string, payload: P, options: DispatchOptions = {}): Promise<string | null> {
    const envelope = this.envelope(job, payload, options)
    const insert = () => this.insert(envelope)
    const run = options.now ? () => this.db.withoutTransaction(insert) : insert
    if (!this.tracer?.enabled) return run()
    return this.tracer.span(
      `publish ${envelope.name}`,
      { kind: 'producer', attributes: { 'messaging.system': 'tsootr', 'messaging.destination.name': envelope.queue } },
      async (span) => {
        const id = await run()
        span.setAttributes({ 'messaging.message.id': envelope.id, 'tsootr.job.deduplicated': id === null })
        return id
      },
    )
  }

  /** Build the envelope of a new job (RFC 0006 §2). */
  envelope<P>(job: JobDefinition<P> | string, payload: P, options: DispatchOptions = {}): Envelope {
    const def = typeof job === 'string' ? undefined : job
    const name = def?.name ?? (job as string)
    checkJobName(name)
    const queue = options.queue ?? def?.queue ?? 'default'
    checkQueueName(queue)
    const checked = def?.payload ? def.payload.parse(payload) : payload
    const now = this.clock.now()
    const available = options.at ?? new Date(now.getTime() + (options.delay ? parseDuration(options.delay) : 0))
    const ambient = currentContext()
    const meta = {
      origin: 'ts',
      ...(typeof ambient?.traceparent === 'string' ? { traceparent: ambient.traceparent } : {}),
      ...(typeof ambient?.locale === 'string' ? { locale: ambient.locale } : {}),
      ...options.meta,
    }
    return {
      spec: 'tsootr.job/1',
      id: ulid(now.getTime()),
      name,
      queue,
      payload: checked ?? null,
      attempt: 0,
      max_attempts: Math.max(1, options.maxAttempts ?? def?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
      backoff: def?.backoff ?? DEFAULT_BACKOFF,
      timeout_ms: def?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      available_at: available.toISOString(),
      created_at: now.toISOString(),
      unique_key: options.uniqueKey ?? null,
      meta,
    }
  }

  /** Insert an envelope (RFC 0006 §4) and wake idle workers. Resolves to null for a duplicate `unique_key`. */
  async insert(envelope: Envelope): Promise<string | null> {
    let json: ReturnType<typeof sql.json>
    try {
      json = sql.json(envelope)
    } catch (error) {
      throw new TsootrError('queue.payload_not_json', `The payload of ${envelope.name} is not JSON: ${error}`)
    }
    const id = await this.db.value<string>(sql`
      insert into tsootr_jobs (id, queue, name, envelope, available_at, unique_key, created_at)
      values (${envelope.id}, ${envelope.queue}, ${envelope.name}, ${json}::jsonb,
              ${new Date(envelope.available_at)}, ${envelope.unique_key}, ${new Date(envelope.created_at)})
      on conflict (unique_key) do nothing
      returning id`)
    if (id === undefined) {
      this.log.debug('queue.duplicate', { name: envelope.name, uniqueKey: envelope.unique_key })
      return null
    }
    // NOTIFY is transactional too: sent when (and if) the surrounding transaction commits
    await this.db.exec(sql`select pg_notify('tsootr_jobs', ${envelope.queue})`)
    return id
  }

  /** Waiting, delayed, running and failed jobs per queue. */
  async stats(): Promise<QueueStats[]> {
    const rows = await this.db.many<{
      queue: string
      ready: number
      delayed: number
      reserved: number
      failed: number
    }>(sql`
      with live as (
        select queue,
               count(*) filter (where reserved_at is null and available_at <= now())::int as ready,
               count(*) filter (where reserved_at is null and available_at > now())::int as delayed,
               count(*) filter (where reserved_at is not null)::int as reserved
        from tsootr_jobs group by queue),
      dead as (select queue, count(*)::int as failed from tsootr_failed_jobs group by queue)
      select coalesce(live.queue, dead.queue) as queue, coalesce(ready, 0) as ready, coalesce(delayed, 0) as delayed,
             coalesce(reserved, 0) as reserved, coalesce(failed, 0) as failed
      from live full join dead on live.queue = dead.queue
      order by 1`)
    return rows
  }

  /** Failed jobs, newest first. */
  async failed(limit = 50): Promise<FailedJob[]> {
    return this.db.many<FailedJob>(
      sql`select * from tsootr_failed_jobs order by failed_at desc, id desc limit ${limit}`,
    )
  }

  /** Put failed jobs back on their queue with fresh attempts. Returns how many moved. */
  async retry(ids: readonly string[] | 'all'): Promise<number> {
    if (ids !== 'all' && !ids.length) return 0
    const which = ids === 'all' ? sql`true` : sql`id in (${sql.join(ids)})`
    return this.db.transaction(async () => {
      const moved = await this.db.many<{ id: string; queue: string }>(sql`
        with gone as (delete from tsootr_failed_jobs where ${which} returning *)
        insert into tsootr_jobs (id, queue, name, envelope, available_at, unique_key)
        select id, queue, name, jsonb_set(envelope, '{attempt}', '0'), now(), envelope->>'unique_key' from gone
        on conflict do nothing
        returning id, queue`)
      for (const queue of new Set(moved.map((m) => m.queue)))
        await this.db.exec(sql`select pg_notify('tsootr_jobs', ${queue})`)
      return moved.length
    })
  }

  /** Delete failed jobs for good. Returns how many. */
  async forget(ids: readonly string[] | 'all'): Promise<number> {
    if (ids !== 'all' && !ids.length) return 0
    const which = ids === 'all' ? sql`true` : sql`id in (${sql.join(ids)})`
    return this.db.exec(sql`delete from tsootr_failed_jobs where ${which}`)
  }
}
