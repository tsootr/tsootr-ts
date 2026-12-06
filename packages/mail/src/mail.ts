import { type Application, Logger, Translator, TsootrError } from '@tsootr/core'
import { afterCommit } from '@tsootr/core/internal'
import { htmlToText, inlineCss, type SafeHtml } from './html'
import { type Address, type AddressLike, type Attachment, address, type Message } from './message'
import type { Transport } from './transports'

/** What a mail's `build` returns. `html` may be a string or an `html` template; `text` defaults to the HTML's text. */
export type MailContent = {
  subject: string
  html?: string | SafeHtml
  text?: string
  attachments?: Attachment[]
  tags?: string[]
  from?: AddressLike
  replyTo?: AddressLike
  headers?: Record<string, string>
}

/** What `build` receives: the recipient's locale and a translator in it. */
export type MailRenderContext = {
  readonly locale: string
  readonly app: Application
  t(key: string, params?: Record<string, unknown>): string
}

/** A mail made by `defineMail()`. */
export type MailDefinition<P = unknown> = {
  readonly name: string
  build(ctx: MailRenderContext, props: P): MailContent | Promise<MailContent>
  /** Example props for `tsootr mail:preview`. */
  preview?(): P | Promise<P>
}

/**
 * Define an email: `build` turns props into content, in the recipient's locale.
 *
 * ```ts
 * // modules/invoices/mail/invoice-reminder.ts
 * export const invoiceReminder = defineMail({
 *   name: 'invoices.reminder',
 *   build: ({ t }, { invoice }: { invoice: Invoice }) => ({
 *     subject: t('invoices.mail.reminder.subject', { ref: invoice.ref }),
 *     html: html`<p>${t('invoices.mail.reminder.body', { due: invoice.dueOn })}</p>`,
 *   }),
 *   preview: () => ({ invoice: sampleInvoice() }),
 * })
 *
 * await ctx.get(Mailer).send(invoiceReminder, { invoice }, { to: customer, locale: customer.locale })
 * ```
 */
export function defineMail<P>(definition: MailDefinition<P>): MailDefinition<P> {
  if (!definition.name) throw new TsootrError('mail.no_name', 'defineMail() needs a name, e.g. "invoices.reminder"')
  return definition
}

/** Who receives a mail, and in which locale it is written. */
export type MailOptions = {
  to: AddressLike | AddressLike[]
  cc?: AddressLike | AddressLike[]
  bcc?: AddressLike | AddressLike[]
  /** The recipient's locale. Default: `i18n.default`. */
  locale?: string
}

/** `config/mail.ts`. */
export type MailConfig = {
  from?: AddressLike
  /** The transport in use: a key of `transports`. Default `'log'`. */
  transport?: string
  transports?: Record<string, Record<string, unknown>>
  /**
   * Queue name for `mailer.queue()` (needs `@tsootr/queue`). Without the queue, queued mail is sent in this
   * process after the current transaction commits.
   */
  queue?: string
  /** Mails served by `tsootr mail:preview` (those with `preview()`). */
  previews?: MailDefinition<never>[]
}

const list = (value: AddressLike | AddressLike[] | undefined): Address[] =>
  value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(address)

/**
 * Renders mails and sends them through the configured transport, now (`send`) or on a worker (`queue`).
 * Rendering always happens in the caller, so a queued message is exactly what was previewed and tested.
 */
export class Mailer {
  /** Set by `MailProvider` when `@tsootr/queue` is installed: queues a rendered message. */
  enqueue?: (message: Message) => Promise<unknown>

  constructor(
    protected readonly app: Application,
    protected readonly config: MailConfig,
    readonly transport: Transport,
    protected readonly log: Logger = Logger.null(),
  ) {}

  /** Build, inline the CSS, derive the text part: the message a transport sends. */
  async render<P>(mail: MailDefinition<P>, props: P, options: MailOptions): Promise<Message> {
    const to = list(options.to)
    if (!to.length) throw new TsootrError('mail.no_recipient', `${mail.name}: no recipient (options.to)`)
    const translator = this.app.resolve(Translator)
    const locale = options.locale ?? translator.defaultLocale
    const content = await mail.build(
      { locale, app: this.app, t: (key, params = {}) => translator.translate(key, params, locale) ?? key },
      props,
    )
    if (!content.subject) throw new TsootrError('mail.no_subject', `${mail.name}: build() returned no subject`)
    const from = content.from ?? this.config.from
    if (!from) throw new TsootrError('mail.no_from', 'No sender: set mail.from in config/mail.ts, or `from` in build()')
    const html = content.html === undefined ? undefined : await inlineCss(String(content.html))
    return {
      from: address(from),
      to,
      cc: list(options.cc),
      bcc: list(options.bcc),
      replyTo: content.replyTo ? address(content.replyTo) : undefined,
      subject: content.subject,
      html,
      text: content.text ?? (html !== undefined ? htmlToText(html) : undefined),
      attachments: content.attachments ?? [],
      tags: content.tags ?? [mail.name],
      headers: content.headers ?? {},
    }
  }

  /** Render and send now. Resolves to the transport's message id. */
  async send<P>(mail: MailDefinition<P>, props: P, options: MailOptions): Promise<{ id: string }> {
    return this.deliver(await this.render(mail, props, options))
  }

  /**
   * Render now, send on a worker (the job `tsootr.send_mail`). Inside a transaction the job is created only if it
   * commits. Without `@tsootr/queue`, sent in this process after the commit (errors logged).
   */
  async queue<P>(mail: MailDefinition<P>, props: P, options: MailOptions): Promise<void> {
    const message = await this.render(mail, props, options)
    if (this.enqueue) {
      await this.enqueue(message)
      return
    }
    afterCommit(() =>
      this.deliver(message).catch((error) => this.log.error('mail.failed', { error, subject: message.subject })),
    )
  }

  /** Send a rendered message with the transport. */
  async deliver(message: Message): Promise<{ id: string }> {
    const result = await this.transport.send(message)
    this.log.info('mail.sent', { id: result.id, to: message.to.map((a) => a.address), subject: message.subject })
    return result
  }
}
