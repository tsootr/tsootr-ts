import type { Application } from '@tsootr/core'
import { type MailConfig, type MailDefinition, Mailer, type MailOptions } from './mail'
import type { Message } from './message'
import { ArrayTransport } from './transports'

/** A mail the fake recorded: its definition's name, the rendered message, and how it was sent. */
export type SentMail = { name: string; message: Message; queued: boolean }

/**
 * A `Mailer` that renders every mail (so templates and translations are exercised) and records it instead of
 * sending it, for app tests:
 *
 * ```ts
 * const mail = new MailFake(app)
 * app.swap(Mailer, mail)
 * await post('/invoices/42/remind')
 * mail.assertSent(invoiceReminder, (m) => m.to[0]?.address === 'ada@example.test')
 * ```
 */
export class MailFake extends Mailer {
  readonly sent: SentMail[] = []

  constructor(app: Application, config: MailConfig = {}) {
    const from = config.from ?? app.config<MailConfig['from']>('mail.from') ?? 'test@example.test'
    super(app, { ...config, from }, new ArrayTransport())
  }

  override async send<P>(mail: MailDefinition<P>, props: P, options: MailOptions): Promise<{ id: string }> {
    this.sent.push({ name: mail.name, message: await this.render(mail, props, options), queued: false })
    return { id: `fake-${this.sent.length}` }
  }

  override async queue<P>(mail: MailDefinition<P>, props: P, options: MailOptions): Promise<void> {
    this.sent.push({ name: mail.name, message: await this.render(mail, props, options), queued: true })
  }

  /** The recorded messages of one mail. */
  of<P>(mail: MailDefinition<P> | string): Message[] {
    const name = typeof mail === 'string' ? mail : mail.name
    return this.sent.filter((s) => s.name === name).map((s) => s.message)
  }

  assertSent<P>(mail: MailDefinition<P> | string, matches: (message: Message) => boolean = () => true): void {
    const name = typeof mail === 'string' ? mail : mail.name
    if (!this.of(mail).some(matches))
      throw new Error(`Expected mail ${name} to be sent${this.of(mail).length ? ' matching the predicate' : ''}`)
  }

  /** Like `assertSent`, for mails given to `queue()` (sent by a worker, after the transaction commits). */
  assertQueued<P>(mail: MailDefinition<P> | string, matches: (message: Message) => boolean = () => true): void {
    const name = typeof mail === 'string' ? mail : mail.name
    const queued = this.sent.filter((s) => s.name === name && s.queued).map((s) => s.message)
    if (!queued.some(matches))
      throw new Error(`Expected mail ${name} to be queued${queued.length ? ' matching the predicate' : ''}`)
  }

  assertNothingSent(): void {
    if (this.sent.length) throw new Error(`Expected no mail, got: ${this.sent.map((s) => s.name).join(', ')}`)
  }
}
