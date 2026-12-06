import { type Application, type Clock, createContext } from '@tsootr/core'
import type { Envelope } from './envelope'
import type { JobContext, JobDefinition } from './job'
import { type DispatchOptions, Queue } from './queue'

/** A dispatch the fake recorded: the envelope, payload checked against the job's schema. */
export type RecordedJob = Envelope

/**
 * A `Queue` that records dispatches instead of writing them, for app tests:
 *
 * ```ts
 * const queue = new QueueFake()
 * app.swap(Queue, queue)
 * await post('/invoices', …)
 * queue.assertDispatched(sendReminder, (p) => p.invoiceId === id)
 * ```
 */
export class QueueFake extends Queue {
  readonly dispatched: RecordedJob[] = []

  constructor(clock?: Clock) {
    super(undefined as never, clock)
  }

  override async dispatch<P>(
    job: JobDefinition<P> | string,
    payload: P,
    options: DispatchOptions = {},
  ): Promise<string | null> {
    return this.insert(this.envelope(job, payload, options))
  }

  override async insert(envelope: Envelope): Promise<string | null> {
    if (envelope.unique_key && this.dispatched.some((e) => e.unique_key === envelope.unique_key)) return null
    this.dispatched.push(structuredClone(envelope))
    return envelope.id
  }

  /** The recorded dispatches of one job. */
  of<P>(job: JobDefinition<P> | string): (Envelope & { payload: P })[] {
    const name = typeof job === 'string' ? job : job.name
    return this.dispatched.filter((e) => e.name === name) as (Envelope & { payload: P })[]
  }

  assertDispatched<P>(
    job: JobDefinition<P> | string,
    matches: (payload: P, envelope: Envelope) => boolean = () => true,
  ) {
    const name = typeof job === 'string' ? job : job.name
    if (!this.of(job).some((e) => matches(e.payload, e)))
      throw new Error(`Expected ${name} to be dispatched${this.of(job).length ? ' with a matching payload' : ''}`)
  }

  assertNotDispatched<P>(job: JobDefinition<P> | string) {
    const count = this.of(job).length
    if (count) throw new Error(`Expected ${typeof job === 'string' ? job : job.name} not to be dispatched (${count}×)`)
  }

  assertCount<P>(job: JobDefinition<P> | string, expected: number) {
    const count = this.of(job).length
    if (count !== expected)
      throw new Error(`Expected ${typeof job === 'string' ? job : job.name} ${expected}×, got ${count}×`)
  }

  /** Run the recorded jobs of `job` now, in order, each in its own job Context; they are then forgotten. */
  async run<P>(app: Application, job: JobDefinition<P>): Promise<void> {
    const pending = this.of(job)
    this.dispatched.splice(0, this.dispatched.length, ...this.dispatched.filter((e) => e.name !== job.name))
    for (const envelope of pending) {
      const ctx = Object.assign(createContext(app, { kind: 'job' }), { job: { ...envelope, attempt: 1 } }) as JobContext
      try {
        await job.handle(ctx, job.payload ? job.payload.parse(envelope.payload) : envelope.payload)
      } finally {
        await ctx.scope.dispose()
      }
    }
  }
}
