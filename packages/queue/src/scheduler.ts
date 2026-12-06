import { type Application, Clock, createContext, Logger } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { localTime } from './cron'
import type { Queue } from './queue'
import type { ScheduleEntry } from './schedule'

/** One run of an entry at a tick. */
export type ScheduleRun = {
  name: string
  scheduledFor: Date
  /** `dispatched` (job queued), `ok` / `failed` (inline task), `skipped` (its previous run is still going). */
  status: 'dispatched' | 'ok' | 'failed' | 'skipped'
  error?: string
}

/** A connection reserved from Bun.sql's pool (only what the leader lock needs). */
type Reserved = { unsafe(query: string): Promise<Record<string, unknown>[]>; release(): void }

/** RFC 0006 §6: the one lock every kit's scheduler takes, so only one scheduler fires tasks. */
const LEADER_LOCK = "select pg_try_advisory_lock(hashtextextended('tsootr:scheduler', 0)) as ok"

/**
 * Fires the scheduled entries each minute. Many instances may run (one per server): only the holder of the
 * Postgres advisory lock `tsootr:scheduler` fires; the others wait and take over if it goes away (RFC 0006 §6).
 * An entry does not overlap itself unless `allowOverlap()`: a job entry is unique while it waits or runs, an
 * inline task is skipped while it is still running.
 */
export class Scheduler {
  private readonly clock: Clock
  private readonly timezone: string
  private readonly log: Logger
  private readonly tasks = new Set<string>()
  private leader?: Reserved
  private running = false
  private loop?: Promise<void>
  private wake?: () => void
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(
    private readonly app: Application,
    private readonly queue: Queue,
    readonly entries: readonly ScheduleEntry[],
    options: { timezone?: string; log?: Logger; clock?: Clock } = {},
  ) {
    this.clock = options.clock ?? new Clock()
    this.timezone = options.timezone ?? 'UTC'
    this.log = options.log ?? Logger.null()
  }

  get isLeader(): boolean {
    return !!this.leader
  }

  tzOf(entry: ScheduleEntry): string {
    return entry.tz ?? this.timezone
  }

  /** The next minute `entry` is due after `after`. */
  next(entry: ScheduleEntry, after: Date = this.clock.now()): Date | undefined {
    const tz = this.tzOf(entry)
    return entry.nextAfter(after, tz, this.app, (d) => localTime(d, tz))
  }

  /** Run every entry due at `now`'s minute (without the leader lock: `start()` takes it). */
  async runDue(now: Date = this.clock.now()): Promise<ScheduleRun[]> {
    const tick = new Date(Math.floor(now.getTime() / 60_000) * 60_000)
    const due = this.entries.filter((e) => e.isDue(localTime(tick, this.tzOf(e)), this.app))
    return Promise.all(due.map((e) => this.run(e, tick)))
  }

  /** Run one entry for `tick`, without checking whether it is due (`schedule:list --run <name>`). */
  async run(entry: ScheduleEntry, tick: Date): Promise<ScheduleRun> {
    const run: ScheduleRun = { name: entry.name, scheduledFor: tick, status: 'ok' }
    try {
      if (entry.job) {
        // unique while waiting or running, so a slow job is not queued again each minute
        const uniqueKey = entry.overlap ? `schedule:${entry.name}:${tick.toISOString()}` : `schedule:${entry.name}`
        const id = await this.queue.dispatch(entry.job, entry.payload as never, { uniqueKey })
        run.status = id === null ? 'skipped' : 'dispatched'
      } else if (entry.task) {
        if (!entry.overlap && this.tasks.has(entry.name)) run.status = 'skipped'
        else await this.runTask(entry, entry.task)
      }
    } catch (error) {
      run.status = 'failed'
      run.error = error instanceof Error ? error.message : String(error)
      this.log.error('schedule.failed', { name: entry.name, error })
    }
    this.log.info('schedule.run', { name: entry.name, status: run.status, tick: tick.toISOString() })
    return run
  }

  private async runTask(entry: ScheduleEntry, task: NonNullable<ScheduleEntry['task']>): Promise<void> {
    this.tasks.add(entry.name)
    const ctx = createContext(this.app, { kind: 'schedule', log: this.log.child({ schedule: entry.name }) })
    try {
      await runInContext({ app: this.app, scope: ctx.scope, requestId: ctx.id }, () => task(ctx))
    } finally {
      this.tasks.delete(entry.name)
      await ctx.scope.dispose()
    }
  }

  /** Fire due entries at each minute while holding the leader lock; standby instances retry each minute. */
  start(): this {
    if (this.running) return this
    this.running = true
    this.loop = this.tickLoop()
    return this
  }

  /** Stop firing, wait for running tasks (up to `timeoutMs`), and give up the leader lock. */
  async stop(timeoutMs = 30_000): Promise<void> {
    this.running = false
    this.wake?.()
    await Promise.race([Promise.allSettled([this.loop, ...this.inFlight]), Bun.sleep(timeoutMs)])
    const leader = this.leader
    this.leader = undefined
    if (leader) {
      // unlock first: a released connection goes back to the pool, still holding a session lock otherwise
      await leader.unsafe("select pg_advisory_unlock(hashtextextended('tsootr:scheduler', 0))").catch(() => {})
      leader.release()
    }
  }

  private async tickLoop(): Promise<void> {
    while (this.running) {
      const now = this.clock.now().getTime()
      await this.pause(60_000 - (now % 60_000) + 50) // just past the next minute boundary
      if (!this.running) break
      try {
        if (!(await this.tryLead())) continue
        const p = this.runDue()
        this.inFlight.add(p)
        void p.finally(() => this.inFlight.delete(p))
      } catch (error) {
        this.log.warn('schedule.tick_failed', { error })
      }
    }
  }

  /** Hold (or take) the leader lock on a reserved connection; a dead connection means the lock is gone. */
  async tryLead(): Promise<boolean> {
    if (this.leader) {
      try {
        await this.leader.unsafe('select 1')
        return true
      } catch {
        this.log.warn('schedule.leader_lost')
        this.leader = undefined
      }
    }
    const conn = (await this.queue.db.transactionPool.reserve()) as unknown as Reserved
    const [row] = await conn.unsafe(LEADER_LOCK)
    if (row?.ok) {
      this.leader = conn
      this.log.info('schedule.leader')
      return true
    }
    conn.release()
    return false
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
}
