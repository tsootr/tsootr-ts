import { join } from 'node:path'
import { arg, Command, flag, fromModules, Logger, names, ServiceProvider } from '@tsootr/core'
import { escapeHtml } from './html'
import { type MailConfig, type MailDefinition, Mailer } from './mail'

declare module '@tsootr/core' {
  interface ModuleRoles {
    /** The module's mails shown by `mail:preview` (those with a `preview`). */
    mails?: MailDefinition[]
  }
}

import type { Message } from './message'
import { createTransport } from './transports'

/** A message as queued: attachments as base64, since the job payload is JSON (RFC 0006 §2). */
type QueuedMessage = Omit<Message, 'attachments'> & {
  attachments: { name: string; type?: string; cid?: string; base64: string }[]
}

const toQueued = (m: Message): QueuedMessage => ({
  ...m,
  attachments: m.attachments.map((a) => ({
    name: a.name,
    type: a.type,
    cid: a.cid,
    base64: Buffer.from(a.content).toString('base64'),
  })),
})
const fromQueued = (m: QueuedMessage): Message => ({
  ...m,
  attachments: m.attachments.map((a) => ({
    name: a.name,
    type: a.type,
    ...(a.cid ? { cid: a.cid } : {}),
    content: new Uint8Array(Buffer.from(a.base64, 'base64')),
  })),
})

/**
 * Binds `Mailer` with the transport `mail.transport` (`smtp`, `resend`, `postmark`, `brevo`, `log`, `array`).
 * With `@tsootr/queue` installed and its provider listed, `mailer.queue()` dispatches the job `tsootr.send_mail`.
 */
export class MailProvider extends ServiceProvider {
  register() {
    this.commands([MailPreviewCommand, MakeMailCommand])
    this.app.singleton(Mailer, (c) => {
      const config = this.config()
      const name = config.transport ?? 'log'
      const transport = createTransport(name, config.transports?.[name] ?? {}, c.resolve(Logger))
      return new Mailer(this.app, config, transport, c.resolve(Logger))
    })
  }

  async boot() {
    // an optional peer: present only when the app installed it
    // @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
    const q = await import('@tsootr/queue').catch(() => undefined)
    if (!q || !this.app.has(q.Queue)) return
    const queue = this.app.resolve(q.Queue)
    const job = q.defineJob<QueuedMessage>({
      name: 'tsootr.send_mail',
      queue: this.config().queue,
      maxAttempts: 5,
      backoff: { strategy: 'exponential', base_ms: 30_000, max_ms: 1_800_000 },
      async handle(ctx, message) {
        await ctx.get(Mailer).deliver(fromQueued(message))
      },
    })
    if (!queue.find(job.name)) queue.register(job as never)
    this.app.resolve(Mailer).enqueue = (message) => queue.dispatch(job, toQueued(message))
  }

  private config(): MailConfig {
    return this.app.config<MailConfig | undefined>('mail') ?? {}
  }
}

/** `tsootr mail:preview`: every mail of `mail.previews`, in each locale, in the browser. */
export class MailPreviewCommand extends Command {
  static signature = 'mail:preview'
  static description = "Preview mails (the modules' mails and mail.previews) in the browser, in each locale"
  static longRunning = true
  static args = { port: flag.number().default(3100) }

  async handle({ port }: Command.Args<typeof MailPreviewCommand>) {
    const app = this.app
    const mails = [
      ...fromModules(app.modules, 'mails'),
      ...(app.config<MailConfig | undefined>('mail')?.previews ?? []),
    ].filter((m) => m.preview)
    const locales = app.config<string[] | undefined>('i18n.locales') ?? ['en']
    const mailer = app.resolve(Mailer)
    const page = (body: string) =>
      new Response(`<!doctype html><meta charset="utf-8">${body}`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    const server = Bun.serve({
      port,
      fetch: async (req) => {
        const [, name, locale, part] = new URL(req.url).pathname.split('/').map(decodeURIComponent)
        const mail = mails.find((m) => m.name === name)
        if (!mail || !locale) {
          const links = mails.flatMap((m) =>
            locales.map((l) => {
              const href = `/${encodeURIComponent(m.name)}/${l}`
              return `<li><a href="${href}">${escapeHtml(m.name)} (${l})</a> · <a href="${href}/text">text</a></li>`
            }),
          )
          return page(`<h1>Mail previews</h1><ul>${links.join('') || '<li>No mail in mail.previews</li>'}</ul>`)
        }
        const props = await (mail.preview as () => unknown)()
        const message = await mailer.render(mail, props as never, { to: 'preview@example.test', locale })
        if (part === 'text')
          return new Response(message.text ?? '', { headers: { 'content-type': 'text/plain; charset=utf-8' } })
        return page(
          `<p><b>${escapeHtml(message.subject)}</b></p>${message.html ?? `<pre>${escapeHtml(message.text ?? '')}</pre>`}`,
        )
      },
    })
    this.info(`Mail previews: http://localhost:${server.port}/ (${mails.length} mails, ${locales.join(', ')})`)
  }
}

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. InvoiceReminder'),
  force: flag.boolean(),
}

/** `tsootr make:mail <module> <Name>`: `modules/<module>/mail/<name>.ts`. */
export class MakeMailCommand extends Command {
  static signature = 'make:mail'
  static description = 'Create a mail'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (!this.requireModule(module)) return 1
    const n = names(name, 'mail')
    const vars = { ...n, mailName: `${module.replace(/-/g, '_')}.${n.snake}` }
    return this.generate(
      join(import.meta.dir, '../stubs'),
      'mail.stub',
      `modules/${module}/mail/${n.kebab}.ts`,
      vars,
      force,
    )
      ? 0
      : 1
  }
}
