import { currentContext } from './context'

/** What packages report through `Instrumentation`. */
export type ObservationKind =
  | 'request'
  | 'exception'
  | 'query'
  | 'log'
  | 'event'
  | 'job'
  | 'schedule'
  | 'mail'
  | 'notification'
  | 'cache'
  | 'ai'
  | 'http_client'
  | 'view'
  | 'realtime'
  | 'flag'

/** One reported fact: its kind, when (epoch ms), the unit of work it belongs to, and the package's data (raw). */
export type Observation = {
  kind: ObservationKind
  at: number
  /** The request, `job:<id>` or `schedule:<name>` that did it, from the ambient context. */
  requestId?: string
  jobId?: string
  /** For a job: the request that dispatched it. */
  originRequestId?: string
  traceId?: string
  userId?: string
  /** The process name from tsootr.toml: `web`, `worker`, `scheduler`… (`TSOOTR_PROCESS`). */
  process?: string
  data: Record<string, unknown>
}

/** The unit-of-work fields of an observation. */
export type ObservationBatch = Pick<Observation, 'requestId' | 'jobId' | 'originRequestId' | 'traceId' | 'userId'>
const BATCH_FIELDS = ['requestId', 'jobId', 'originRequestId', 'traceId', 'userId'] as const

/**
 * Where packages report what they do (requests, queries, jobs, mail…) for development tools such as
 * `@tsootr/inspector`. Nothing listens in production: `report()` is then one boolean check, and the data closure
 * is never called.
 *
 * ```ts
 * instrumentation.report('query', () => ({ sql, params, ms }))
 * const off = instrumentation.observe((o) => console.log(o.kind, o.data))
 * ```
 */
export class Instrumentation {
  private observers: ((o: Observation) => void)[] = []

  /** Something listens: worth building data that is costly to gather (a response body). */
  get active(): boolean {
    return this.observers.length > 0
  }

  /** Listen to every report; returns a function that stops listening. An observer that throws is ignored. */
  observe(fn: (o: Observation) => void): () => void {
    this.observers.push(fn)
    return () => {
      this.observers = this.observers.filter((o) => o !== fn)
    }
  }

  /**
   * Report a fact. `data` is called only when something observes. The batch fields come from the ambient context;
   * `batch` sets them for code running outside it (after a request's context ended).
   */
  report(kind: ObservationKind, data: () => Record<string, unknown>, batch?: ObservationBatch): void {
    if (this.observers.length === 0) return
    const ctx = currentContext()
    const observation: Observation = { kind, at: Date.now(), data: data() }
    for (const field of BATCH_FIELDS) {
      const value = batch?.[field] ?? ctx?.[field]
      if ((typeof value === 'string' && value) || typeof value === 'number' || typeof value === 'bigint')
        observation[field] = String(value)
    }
    if (process.env.TSOOTR_PROCESS) observation.process = process.env.TSOOTR_PROCESS
    for (const fn of this.observers) {
      try {
        fn(observation)
      } catch {}
    }
  }
}
