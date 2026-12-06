import { type Application, Logger, Translator, TsootrError } from '@tsootr/core'
import { afterCommit } from '@tsootr/core/internal'
import type { Channel, ChannelConfig } from './channels'
import {
  E164,
  type MailMessage,
  type MessageContext,
  type NotificationDefinition,
  type Recipient,
  routeFor,
} from './notification'

/** One notification on one channel: a `tsootr_notification_deliveries` row, and the queued job's payload. */
export type Delivery = {
  id: string
  recipientId?: string
  /** The notification's name. */
  type: string
  channel: string
  /** The address on that channel: an email, an E.164 phone, a user id. */
  route: string
  message: unknown
  locale: string
}

export type DeliveryStatus = 'queued' | 'sent' | 'manual' | 'failed'

/** An in-app notification (`database` channel). */
export type InboxItem = { id: string; type: string; data: unknown; readAt: Date | null; createdAt: Date }

/** Delivery records and the inbox; `NotificationProvider` sets one on Postgres when `@tsootr/database` is there. */
export interface NotificationStore {
  notify(delivery: Delivery): Promise<void>
  record(delivery: Delivery, status: DeliveryStatus): Promise<void>
  mark(id: string, status: DeliveryStatus, details?: { error?: string; providerId?: string }): Promise<void>
  inbox(recipientId: string, options?: { unread?: boolean; limit?: number }): Promise<InboxItem[]>
  markRead(recipientId: string, ids: readonly string[] | 'all'): Promise<number>
}

/** `config/notification.ts`. */
export type NotificationConfig = {
  /** The queue of delivery jobs (`tsootr.send_notification`). Default `'default'`. */
  queue?: string
  /** `{ driver: 'africastalking', username, apiKey, from? }`, `{ driver: 'twilio', … }`, `log` (default), `manual`. */
  sms?: ChannelConfig
  /** `{ driver: 'cloud', phoneNumberId, accessToken }`, `log` (default), `manual`. */
  whatsapp?: ChannelConfig
}

/**
 * Sends notifications. Messages are built now, in the recipient's locale. `database` is written in the current
 * transaction, `mail` goes to the Mailer (queued), and every other channel is delivered by a job
 * (`tsootr.send_notification`) created in the current transaction, or after the commit without `@tsootr/queue`.
 */
export class Notifier {
  private readonly channels = new Map<string, Channel>()
  /** Set by `NotificationProvider` with `@tsootr/queue`: queues one delivery. */
  enqueue?: (delivery: Delivery) => Promise<unknown>
  /** Set by `NotificationProvider` with `@tsootr/mail`: hands a mail message to the Mailer. */
  mail?: (message: MailMessage, to: Recipient, locale: string) => Promise<void>
  store?: NotificationStore

  constructor(
    protected readonly app: Application,
    protected readonly log: Logger = Logger.null(),
  ) {}

  /** Add (or replace) a channel. */
  extend(name: string, channel: Channel): this {
    this.channels.set(name, channel)
    return this
  }

  channel(name: string): Channel {
    const channel = this.channels.get(name)
    if (!channel) throw new TsootrError('notification.unknown_channel', `No notification channel "${name}"`)
    return channel
  }

  /** Build and hand over every channel's message. Resolves to the deliveries (one per channel). */
  async send<P>(to: Recipient, notification: NotificationDefinition<P>, props: P): Promise<Delivery[]> {
    const translator = this.app.resolve(Translator)
    const locale = to.locale ?? translator.defaultLocale
    const ctx: MessageContext = {
      to,
      locale,
      app: this.app,
      t: (key, params = {}) => translator.translate(key, params, locale) ?? key,
    }
    const via =
      notification.via?.(to, props) ??
      Object.keys(notification.messages).filter((c) => notification.messages[c] && routeFor(c, to))
    const deliveries: Delivery[] = []
    for (const channel of via) {
      const build = notification.messages[channel]
      if (!build)
        throw new TsootrError('notification.no_message', `${notification.name} has no message for "${channel}"`)
      const route = routeFor(channel, to)
      if (!route)
        throw new TsootrError(
          'notification.no_route',
          `${notification.name}: the recipient has no route for ${channel}`,
        )
      if ((channel === 'sms' || channel === 'whatsapp') && !E164.test(route))
        throw new TsootrError('notification.bad_phone', `"${route}" is not an E.164 phone number (+254712345678)`)
      const delivery: Delivery = {
        id: Bun.randomUUIDv7(),
        recipientId: to.id,
        type: notification.name,
        channel,
        route,
        message: await build(ctx, props),
        locale,
      }
      await this.deliver(delivery, to)
      deliveries.push(delivery)
    }
    return deliveries
  }

  /** The same notification to many recipients, one after the other. */
  async sendMany<P>(recipients: Iterable<Recipient>, notification: NotificationDefinition<P>, props: P): Promise<void> {
    for (const to of recipients) await this.send(to, notification, props)
  }

  protected async deliver(delivery: Delivery, to: Recipient): Promise<void> {
    if (delivery.channel === 'mail') {
      if (!this.mail)
        throw new TsootrError('notification.no_mail', 'The mail channel needs @tsootr/mail (MailProvider)')
      await this.mail(delivery.message as MailMessage, to, delivery.locale)
      // the mail job reports itself; the record keeps no copy of the mail
      return this.store?.record({ ...delivery, message: null }, 'queued')
    }
    if (delivery.channel === 'database') {
      if (!this.store) throw new TsootrError('notification.no_database', 'The database channel needs @tsootr/database')
      await this.store.notify(delivery)
      return this.store.record(delivery, 'sent')
    }
    this.channel(delivery.channel) // an unknown channel fails here, in the request, not later in a worker
    await this.store?.record(delivery, 'queued')
    if (this.enqueue) await this.enqueue(delivery)
    else afterCommit(() => this.run(delivery).catch(() => {})) // run() has logged and recorded the failure
  }

  /** Deliver on its channel (the job, or after the commit without a queue) and record the outcome; throws to retry. */
  async run(delivery: Delivery): Promise<void> {
    try {
      const channel = this.channel(delivery.channel)
      const result = await channel.send({
        route: delivery.route,
        message: delivery.message,
        type: delivery.type,
        deliveryId: delivery.id,
      })
      await this.store?.mark(delivery.id, channel.manual ? 'manual' : 'sent', { providerId: result?.id })
      this.log.info('notification.sent', { id: delivery.id, channel: delivery.channel, type: delivery.type })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.store?.mark(delivery.id, 'failed', { error: message })
      this.log.error('notification.failed', { id: delivery.id, channel: delivery.channel, error })
      throw error
    }
  }

  /** The recipient's in-app notifications, newest first (needs the database store). */
  inbox(recipientId: string, options?: { unread?: boolean; limit?: number }): Promise<InboxItem[]> {
    if (!this.store) throw new TsootrError('notification.no_database', 'The inbox needs @tsootr/database')
    return this.store.inbox(recipientId, options)
  }

  /** Mark in-app notifications read; only the recipient's own. Returns how many changed. */
  markRead(recipientId: string, ids: readonly string[] | 'all'): Promise<number> {
    if (!this.store) throw new TsootrError('notification.no_database', 'The inbox needs @tsootr/database')
    return this.store.markRead(recipientId, ids)
  }
}
