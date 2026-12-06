import { join } from 'node:path'
import {
  Clock,
  EventBus,
  type EventInstance,
  fromModules,
  Logger,
  Metrics,
  ServiceProvider,
  Tracer,
} from '@tsootr/core'
import { addMigrations, Database, DatabaseProvider, sql } from '@tsootr/database'
import { queueCommands } from './commands'
import { defineJob, type JobDefinition } from './job'
import { Queue } from './queue'
import { buildSchedule, type ScheduleDefinition } from './schedule'
import { Scheduler } from './scheduler'
import type { Worker, WorkerOptions } from './worker'

/** `config/queue.ts`. */
declare module '@tsootr/core' {
  interface ModuleRoles {
    /** The module's jobs, registered at boot. */
    jobs?: JobDefinition<never>[]
    /** The module's schedule, fired by `schedule:run`. */
    schedule?: ScheduleDefinition
  }
}

export type QueueConfig = {
  /** Jobs outside any module, registered after the modules' (RFC 0002: listed explicitly, never discovered). */
  jobs?: JobDefinition<never>[]
  /** Schedules outside any module, fired by `schedule:run` with the modules'. */
  schedule?: ScheduleDefinition[]
  /** The default time zone of schedule entries. Default `'UTC'`. */
  timezone?: string
  /** Defaults for `queue:work`. */
  worker?: WorkerOptions
}

/**
 * The built-in job that runs a queued event listener (`bus.listen(E, L, { queued: true })`) on a worker.
 * The listener is found again by event name and class name, so it must be registered in the worker too.
 */
export const queuedListener = defineJob<{ event: string; listener: string; payload: unknown }>({
  name: 'tsootr.queued_listener',
  async handle(ctx, { event, listener, payload }) {
    for (const [cls, registered] of ctx.get(EventBus).listeners()) {
      if (cls.eventName !== event) continue
      const found = registered.find((r) => r.cls.name === listener)
      if (!found) continue
      const instance = ctx.scope.resolve(found.cls) as {
        handle(payload: unknown, event: EventInstance<unknown>): unknown
      }
      return instance.handle(payload, new cls(payload as never))
    }
    throw new Error(`queue.unknown_listener: ${listener} is not registered for ${event} in this process`)
  },
})

/** The workers and schedulers this process started, stopped together at shutdown. */
export class QueueRuntime {
  readonly workers: Worker[] = []
  readonly schedulers: Scheduler[] = []

  async stop(timeoutMs?: number): Promise<void> {
    await Promise.all([...this.workers.map((w) => w.stop(timeoutMs)), ...this.schedulers.map((s) => s.stop(timeoutMs))])
  }
}

/**
 * Binds `Queue` and `Scheduler`, ships the queue tables' migration (RFC 0006 §3), registers the jobs of
 * `queue.jobs`, and runs queued event listeners as jobs.
 */
export class QueueProvider extends ServiceProvider {
  static dependsOn = [DatabaseProvider]

  register() {
    addMigrations(join(import.meta.dir, '../migrations'), 'queue')
    this.commands(queueCommands)
    this.describe('jobs', () =>
      this.app
        .resolve(Queue)
        .registered()
        .map((j) => ({ name: j.name, queue: j.queue, maxAttempts: j.maxAttempts, timeoutMs: j.timeoutMs })),
    )
    this.app.singleton(
      Queue,
      (c) => new Queue(c.resolve(Database), c.resolve(Clock), c.resolve(Logger), c.resolve(Tracer)),
    )
    this.app.singleton(QueueRuntime, () => new QueueRuntime())
    this.app.singleton(Scheduler, (c) => {
      const config = this.config()
      return new Scheduler(
        this.app,
        c.resolve(Queue),
        buildSchedule([...fromModules(this.app.modules, 'schedule'), ...(config.schedule ?? [])]),
        {
          timezone: config.timezone,
          clock: c.resolve(Clock),
          log: c.resolve(Logger),
        },
      )
    })
  }

  boot() {
    const queue = this.app.resolve(Queue)
    queue.register(
      queuedListener as JobDefinition<never>,
      ...fromModules(this.app.modules, 'jobs'),
      ...(this.config().jobs ?? []),
    )
    this.observeQueues(queue)
    this.app.resolve(EventBus).dispatchQueued = async ({ listener, event, payload, options }) => {
      await queue.dispatch(
        queuedListener,
        { event: event.eventName, listener: listener.name, payload },
        { queue: options.queue, maxAttempts: options.tries },
      )
    }
  }

  async shutdown() {
    await this.app.resolve(QueueRuntime).stop()
  }

  /**
   * Gauges for autoscaling and alerts, read when metrics are collected: jobs ready to run and the age of the oldest
   * one, per queue (the queues of the registered jobs and of the worker config).
   */
  private observeQueues(queue: Queue) {
    const metrics = this.app.resolve(Metrics)
    if (!metrics.enabled) return
    const names = new Set([
      'default',
      ...queue.registered().map((j) => j.queue),
      ...(this.config().worker?.queues ?? []),
    ])
    for (const name of names) {
      const ready = sql`from tsootr_jobs where queue = ${name} and reserved_at is null and available_at <= now()`
      metrics.observe(
        'tsootr.queue.depth',
        async () => (await queue.db.value<number>(sql`select count(*)::int ${ready}`)) ?? 0,
        {
          'messaging.destination.name': name,
        },
      )
      metrics.observe(
        'tsootr.queue.oldest.age',
        async () =>
          (await queue.db.value<number>(
            sql`select coalesce(extract(epoch from now() - min(available_at)), 0)::float8 ${ready}`,
          )) ?? 0,
        { 'messaging.destination.name': name },
      )
    }
  }

  private config(): QueueConfig {
    return this.app.config<QueueConfig | undefined>('queue') ?? {}
  }
}
