import { randomUUID } from 'node:crypto'
import {
  type Application,
  type DeliveryOptions,
  formatAlert,
  type LogBatch,
  Logger,
  type LogLevel,
  type LogSink,
  type RemoteTarget,
} from '@tsootr/core'
import { type Channel, type ChannelConfig, createChannel } from './channels'
import { Notifier } from './notifier'

/**
 * Sends a log batch as one short text through a notification channel, to each number. It calls the channel
 * itself, not `Notifier`: no delivery record and no job, since the database or the queue may be what is failing.
 */
export class NotificationLogSink implements LogSink {
  constructor(
    private readonly channel: Channel,
    private readonly to: readonly string[],
    private readonly maxLength = 160,
  ) {}

  async write(batch: LogBatch): Promise<void> {
    const message = formatAlert(batch, { maxLength: this.maxLength, style: 'short' })
    // every number is tried, even when one fails
    const results = await Promise.allSettled(
      this.to.map((route) => this.channel.send({ route, message, type: 'log.alert', deliveryId: randomUUID() })),
    )
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed.length) throw failed[0]?.reason
  }
}

/** Options of `smsAlerts()`. */
export type SmsAlertOptions = DeliveryOptions & {
  /** The phone numbers, E.164 (`+33612345678`). */
  to: readonly string[]
  /** The lowest level sent (default `error`). */
  level?: LogLevel
}

/**
 * A log target that sends errors by SMS, through the `sms` channel of `config/notification.ts` (the one `Notifier`
 * uses when `NotificationProvider` is listed). SMS costs money, so the defaults are strict: entries wait a minute
 * and go as one text, at most 4 texts an hour.
 *
 * ```ts
 * // config/log.ts
 * targets: [{ type: 'stdout' }, smsAlerts({ to: [env.ONCALL_PHONE] })]
 * ```
 */
export function smsAlerts(options: SmsAlertOptions): RemoteTarget {
  const { to, ...delivery } = options
  return {
    waitMs: 60_000,
    limit: { count: 4, perMs: 3_600_000 },
    ...delivery,
    type: 'sink',
    name: 'sms',
    sink: (app: Application) => {
      const channel = app.has(Notifier)
        ? app.resolve(Notifier).channel('sms')
        : createChannel('sms', app.config<ChannelConfig | undefined>('notification.sms'), app.resolve(Logger))
      return new NotificationLogSink(channel, to)
    },
  }
}
