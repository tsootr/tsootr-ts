import { join } from 'node:path'
import { arg, Command, flag, names } from '@tsootr/core'
import { QueueRuntime } from './provider'
import { Queue } from './queue'
import { Scheduler } from './scheduler'
import { Worker } from './worker'

const STUBS = join(import.meta.dir, '../stubs')

/** `tsootr queue:work`: a worker (RFC 0009); SIGTERM lets running jobs finish. */
export class QueueWorkCommand extends Command {
  static signature = 'queue:work'
  static description = 'Run a queue worker'
  static longRunning = true
  static args = {
    queue: flag.list().describe('Queues to work: --queue=default,mail (default: queue.worker.queues, else default)'),
    concurrency: flag.number().optional().describe('Jobs at the same time (default 1)'),
    once: flag.boolean().describe('Run the ready jobs, then exit'),
  }
  async handle({ queue, concurrency, once }: Command.Args<typeof QueueWorkCommand>) {
    const defaults = this.app.config<{ queues?: string[]; concurrency?: number; pollMs?: number } | undefined>(
      'queue.worker',
    )
    const worker = new Worker(
      this.app,
      this.app.resolve(Queue),
      {
        ...defaults,
        queues: queue.length ? queue : defaults?.queues,
        concurrency: concurrency ?? defaults?.concurrency,
      },
      this.log,
    )
    if (once) {
      this.info(`Ran ${await worker.drain()} job(s)`)
      return 0
    }
    this.app.resolve(QueueRuntime).workers.push(worker.start())
    return 0
  }
}

/** `tsootr queue:failed`: the failed jobs, newest first. */
export class QueueFailedCommand extends Command {
  static signature = 'queue:failed'
  static description = 'List failed jobs'
  static args = { json: flag.boolean(), limit: flag.number().optional() }
  async handle({ json, limit }: Command.Args<typeof QueueFailedCommand>) {
    const failed = await this.app.resolve(Queue).failed(limit ?? 50)
    if (json) {
      this.line(JSON.stringify(failed))
      return 0
    }
    if (!failed.length) this.info('No failed jobs')
    for (const f of failed)
      this.line(`${f.id}  ${f.name}  ${f.queue}  ${f.failedAt.toISOString()}  ${f.error.split('\n')[0]}`)
    return 0
  }
}

/** `tsootr queue:retry <id|--all>`: failed jobs back on their queue, with fresh attempts. */
export class QueueRetryCommand extends Command {
  static signature = 'queue:retry'
  static description = 'Retry failed jobs'
  static args = { id: arg.string().optional().describe('A failed job id (see queue:failed)'), all: flag.boolean() }
  async handle({ id, all }: Command.Args<typeof QueueRetryCommand>) {
    if (!all && !id) {
      this.error('Give a job id, or --all')
      return 1
    }
    const moved = await this.app.resolve(Queue).retry(all ? 'all' : [id as string])
    this.info(`${moved} job(s) back on their queue`)
    return 0
  }
}

/** `tsootr schedule:run`: the scheduler (RFC 0006 §6); every instance may run it, one fires. */
export class ScheduleRunCommand extends Command {
  static signature = 'schedule:run'
  static description = 'Run the scheduler'
  static longRunning = true
  handle() {
    this.app.resolve(QueueRuntime).schedulers.push(this.app.resolve(Scheduler).start())
    return 0
  }
}

/** `tsootr schedule:list`: entries, their time zone and next run. */
export class ScheduleListCommand extends Command {
  static signature = 'schedule:list'
  static description = 'List scheduled tasks'
  static args = { json: flag.boolean() }
  handle({ json }: Command.Args<typeof ScheduleListCommand>) {
    const scheduler = this.app.resolve(Scheduler)
    const rows = scheduler.entries.map((e) => ({
      name: e.name,
      when: e.description,
      timezone: scheduler.tzOf(e),
      next: scheduler.next(e)?.toISOString() ?? null,
      kind: e.job ? 'job' : 'task',
    }))
    if (json) this.line(JSON.stringify(rows))
    else for (const r of rows) this.line(`${r.name}  ${r.when} (${r.timezone})  next: ${r.next ?? '-'}`)
    return 0
  }
}

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. SendReminder'),
  force: flag.boolean(),
}

/** `tsootr make:job <module> <Name>`: `modules/<module>/jobs/<name>.ts`, named `<module>.<name>` (RFC 0006 §2). */
export class MakeJobCommand extends Command {
  static signature = 'make:job'
  static description = 'Create a job'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (!this.requireModule(module)) return 1
    const n = names(name, 'job')
    const vars = { ...n, jobName: `${module.replace(/-/g, '_')}.${n.snake}` }
    const ok = this.generate(STUBS, 'job.stub', `modules/${module}/jobs/${n.kebab}.ts`, vars, force)
    if (ok) this.line(`  register it: queue.jobs in config/queue.ts`)
    return ok ? 0 : 1
  }
}

export const queueCommands = [
  QueueWorkCommand,
  QueueFailedCommand,
  QueueRetryCommand,
  ScheduleRunCommand,
  ScheduleListCommand,
  MakeJobCommand,
]
