import { type Context, type Duration, parseDuration } from '@tsootr/core'
import {
  type Backoff,
  checkJobName,
  checkQueueName,
  DEFAULT_BACKOFF,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TIMEOUT_MS,
  type Envelope,
} from './envelope'

/** What a job's `handle` receives: the unit-of-work Context (RFC 0001 §6) plus the envelope being run. */
export interface JobContext extends Context {
  readonly kind: 'job'
  /** The envelope; `job.attempt` is 1 on the first run. */
  readonly job: Readonly<Envelope>
}

/** Anything with `parse()`: a `v` schema from `@tsootr/validation`, or your own. */
export type PayloadSchema<P> = { parse(value: unknown): P }

/** Per-job defaults; `dispatch()` options override `queue` and `maxAttempts`. */
export type JobOptions = {
  /** Default `'default'`. */
  queue?: string
  /** Attempts in all, the first included. Default 3. */
  maxAttempts?: number
  /** Default: exponential from 5 s, capped at 10 min. */
  backoff?: Backoff
  /** A run longer than this fails (and is retried); `ctx.signal` aborts at that moment. Default `'60s'`. */
  timeout?: Duration
}

/** A job made by `defineJob()`: registered with the queue by name, dispatched with `queue.dispatch(job, payload)`. */
export type JobDefinition<P = unknown> = {
  readonly name: string
  readonly queue: string
  readonly maxAttempts: number
  readonly backoff: Backoff
  readonly timeoutMs: number
  readonly payload?: PayloadSchema<P>
  handle(ctx: JobContext, payload: P): unknown
  /** Called once, after the last attempt failed. */
  failed?(ctx: JobContext, payload: P, error: Error): unknown
}

/**
 * Define a job. The name is the contract (RFC 0006 §2): `<module>.<verb_noun>`, so a worker in another language
 * can run it. Give `payload` a schema to check it on dispatch and again before each run.
 *
 * ```ts
 * // modules/invoices/jobs.ts
 * export const sendReminder = defineJob({
 *   name: 'invoices.send_reminder',
 *   payload: v.object({ invoiceId: v.string() }),
 *   maxAttempts: 5,
 *   async handle(ctx, { invoiceId }) {
 *     const invoice = await ctx.get(InvoiceRepository).findOrFail(invoiceId)
 *     await ctx.get(Mailer).send(reminderMail(invoice))
 *   },
 * })
 * ```
 */
export function defineJob<P = undefined>(
  definition: JobOptions & {
    name: string
    payload?: PayloadSchema<P>
    handle(ctx: JobContext, payload: P): unknown
    failed?(ctx: JobContext, payload: P, error: Error): unknown
  },
): JobDefinition<P> {
  checkJobName(definition.name)
  const queue = definition.queue ?? 'default'
  checkQueueName(queue)
  return {
    name: definition.name,
    queue,
    maxAttempts: Math.max(1, definition.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
    backoff: definition.backoff ?? DEFAULT_BACKOFF,
    timeoutMs: definition.timeout === undefined ? DEFAULT_TIMEOUT_MS : parseDuration(definition.timeout),
    payload: definition.payload,
    handle: definition.handle,
    failed: definition.failed,
  }
}
