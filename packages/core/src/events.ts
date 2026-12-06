import type { Application } from './application'
import type { Container } from './container'
import { afterCommit, currentContext, runInContext } from './context'
import { Instrumentation } from './instrumentation'
import { Logger } from './logger'
import type { Class } from './token'

/** A listener function for an event's payload. */
export type EventHandler<P> = (payload: P, event: EventInstance<P>) => unknown

export interface EventInstance<P> {
  readonly payload: P
}

/** The class an `Event<P>(name)` call produces. */
export interface EventClass<P = unknown> {
  readonly eventName: string
  new (payload: P): EventInstance<P>
}

/** Any event class, whatever its payload (for storage and registries). */
export type AnyEventClass = { readonly eventName: string; new (payload: never): EventInstance<unknown> }

/**
 * Define an event: a small typed class with a dot.case, past-tense name. Emit and listen through the `EventBus`.
 *
 * ```ts
 * export class InvoicePaid extends Event<{ invoiceId: string; amount: Money }>('invoices.invoice_paid') {}
 * await ctx.get(EventBus).emit(InvoicePaid, { invoiceId, amount })
 * ```
 */
export function Event<P>(name: string) {
  return class TsootrEvent implements EventInstance<P> {
    static readonly eventName = name
    constructor(readonly payload: P) {}
  }
}

export type ListenerOptions = {
  /** Run as a job (through @tsootr/queue when installed), after the current transaction commits. */
  queued?: boolean
  /** Queue options (queue name, tries, backoff), passed to the queue dispatcher. */
  queue?: string
  tries?: number
  backoff?: unknown
}

/** A listener class: built by the container (so it can `@inject` dependencies), then `handle()` is called. */
export type ListenerClass = Class<{ handle(payload: never, event: never): unknown }>

type Registered = { cls: Class; options: ListenerOptions }

/** What @tsootr/queue provides to run queued listeners as jobs. */
export type QueuedListenerDispatcher = (job: {
  listener: Class
  event: AnyEventClass
  payload: unknown
  options: ListenerOptions
}) => Promise<void> | void

type Handle = { handle(payload: unknown, event: EventInstance<unknown>): unknown }

/**
 * The application's event bus (a singleton). Synchronous listeners run in order inside the emitter's context and
 * transaction; an error propagates to the emitter. Queued listeners run after the transaction commits.
 */
export class EventBus {
  private readonly closures = new Map<AnyEventClass, EventHandler<never>[]>()
  private readonly classes = new Map<AnyEventClass, Registered[]>()
  /** Set by @tsootr/queue. Without it, queued listeners run in-process after commit. */
  dispatchQueued?: QueuedListenerDispatcher

  constructor(
    private readonly app: Container,
    private readonly log: Logger = Logger.null(),
  ) {}

  /**
   * Register a listener class for one or more events, usually in a module's provider:
   *
   * ```ts
   * bus.listen(InvoicePaid, SendReceiptListener, { queued: true })
   * ```
   */
  listen(events: AnyEventClass | readonly AnyEventClass[], cls: ListenerClass, options: ListenerOptions = {}): this {
    for (const e of Array.isArray(events) ? events : [events]) {
      this.classes.set(e, [...(this.classes.get(e) ?? []), { cls, options }])
    }
    return this
  }

  /** The listener classes registered per event (for `tsootr events` and the queue). */
  listeners(): ReadonlyMap<AnyEventClass, readonly Registered[]> {
    return this.classes
  }

  /** Listen with a function; returns a function that removes the listener. */
  on<P>(event: EventClass<P>, handler: EventHandler<P>): () => void {
    const list = [...(this.closures.get(event) ?? []), handler as EventHandler<never>]
    this.closures.set(event, list)
    return () => {
      this.closures.set(
        event,
        (this.closures.get(event) ?? []).filter((h) => h !== handler),
      )
    }
  }

  async emit<P>(event: EventClass<P>, payload: P): Promise<void> {
    const instance = new event(payload)
    if (this.app.has(Instrumentation))
      this.app.resolve(Instrumentation).report('event', () => ({
        name: event.eventName,
        class: event.name,
        payload,
        listeners: (this.closures.get(event)?.length ?? 0) + (this.classes.get(event)?.length ?? 0),
        queued: (this.classes.get(event) ?? []).filter((l) => l.options.queued).map((l) => l.cls.name),
      }))
    for (const handler of this.closures.get(event) ?? []) await (handler as EventHandler<P>)(payload, instance)
    for (const { cls, options } of this.classes.get(event) ?? []) {
      if (options.queued) {
        afterCommit(() => this.runQueued(cls, event, payload, options))
        continue
      }
      const container = currentContext()?.scope ?? this.app
      await (container.resolve(cls) as Handle).handle(payload, instance as EventInstance<unknown>)
    }
  }

  private async runQueued(cls: Class, event: AnyEventClass, payload: unknown, options: ListenerOptions): Promise<void> {
    try {
      if (this.dispatchQueued) return await this.dispatchQueued({ listener: cls, event, payload, options })
      // no queue installed: run in-process, in a fresh scope, errors logged (the emitter has already returned)
      const scope = this.app.createScope()
      const ctx = currentContext()
      await runInContext({ ...(ctx ?? { app: this.app as Application }), scope, tx: undefined }, async () => {
        try {
          await (scope.resolve(cls) as Handle).handle(payload, new event(payload as never))
        } finally {
          await scope.dispose()
        }
      })
    } catch (error) {
      this.log.error(`Queued listener ${cls.name} failed for ${event.eventName}`, {
        error,
        listener: cls.name,
        event: event.eventName,
      })
    }
  }
}
