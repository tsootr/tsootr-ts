import { join } from 'node:path'
import { arg, Command, flag, Logger, names, ServiceProvider } from '@tsootr/core'
import { createChannel } from './channels'
import { type Delivery, type NotificationConfig, Notifier } from './notifier'

/**
 * Binds `Notifier` with the `sms` and `whatsapp` channels of `config/notification.ts`. The optional peers add
 * the rest when they are installed and their providers listed: `@tsootr/database` the `database` channel and
 * delivery records, `@tsootr/mail` the `mail` channel, `@tsootr/queue` one job per delivery.
 */
export class NotificationProvider extends ServiceProvider {
  register() {
    this.commands([MakeNotificationCommand])
    this.app.singleton(Notifier, (c) => {
      const config = this.config()
      const log = c.resolve(Logger)
      return new Notifier(this.app, log)
        .extend('sms', createChannel('sms', config.sms, log))
        .extend('whatsapp', createChannel('whatsapp', config.whatsapp, log))
    })
  }

  async boot() {
    const notifier = this.app.resolve(Notifier)
    // optional peers: each module below imports one, so it is loaded only when that peer is installed
    const store = await import('./store').catch(() => undefined)
    // @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
    const db = store && (await import('@tsootr/database'))
    if (store && db && this.app.has(db.Database)) {
      store.registerMigrations()
      notifier.store = new store.DatabaseNotificationStore(this.app.resolve(db.Database))
    }
    const mail = await import('./mail-channel').catch(() => undefined)
    if (mail && this.app.has(mail.Mailer)) notifier.mail = mail.mailSender(this.app)

    // @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
    const q = await import('@tsootr/queue').catch(() => undefined)
    if (!q || !this.app.has(q.Queue)) return
    const queue = this.app.resolve(q.Queue)
    const job = q.defineJob<Delivery>({
      name: 'tsootr.send_notification',
      queue: this.config().queue,
      maxAttempts: 5,
      backoff: { strategy: 'exponential', base_ms: 30_000, max_ms: 1_800_000 },
      handle: (ctx, delivery) => ctx.get(Notifier).run(delivery),
    })
    if (!queue.find(job.name)) queue.register(job as never)
    notifier.enqueue = (delivery) => queue.dispatch(job, delivery)
  }

  private config(): NotificationConfig {
    return this.app.config<NotificationConfig | undefined>('notification') ?? {}
  }
}

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. InvoiceOverdue'),
  force: flag.boolean(),
}

/** `tsootr make:notification <module> <Name>`: `modules/<module>/notifications/<name>.ts`. */
export class MakeNotificationCommand extends Command {
  static signature = 'make:notification'
  static description = 'Create a notification'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (!this.requireModule(module)) return 1
    const n = names(name, 'notification')
    const vars = { ...n, notificationName: `${module.replace(/-/g, '_')}.${n.snake}` }
    const target = `modules/${module}/notifications/${n.kebab}.ts`
    return this.generate(join(import.meta.dir, '../stubs'), 'notification.stub', target, vars, force) ? 0 : 1
  }
}
