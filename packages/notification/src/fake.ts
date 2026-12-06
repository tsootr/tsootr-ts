import type { Application } from '@tsootr/core'
import type { NotificationDefinition, Recipient } from './notification'
import { type Delivery, Notifier } from './notifier'

/**
 * A `Notifier` that builds every message (so translations and builders are exercised) and records the
 * deliveries instead of sending them, for app tests:
 *
 * ```ts
 * const notifications = new NotificationFake(app)
 * app.swap(Notifier, notifications)
 * notifications.assertSent(invoiceOverdue, (d) => d.channel === 'sms' && d.route === '+254712345678')
 * ```
 */
export class NotificationFake extends Notifier {
  readonly deliveries: Delivery[] = []

  constructor(app: Application) {
    super(app)
  }

  protected override async deliver(delivery: Delivery, _to: Recipient): Promise<void> {
    this.deliveries.push(delivery)
  }

  /** The recorded deliveries of one notification. */
  of<P>(notification: NotificationDefinition<P> | string): Delivery[] {
    const name = typeof notification === 'string' ? notification : notification.name
    return this.deliveries.filter((d) => d.type === name)
  }

  assertSent<P>(
    notification: NotificationDefinition<P> | string,
    matches: (delivery: Delivery) => boolean = () => true,
  ): void {
    const name = typeof notification === 'string' ? notification : notification.name
    if (!this.of(notification).some(matches))
      throw new Error(`Expected ${name} to be sent${this.of(notification).length ? ' matching the predicate' : ''}`)
  }

  assertNothingSent(): void {
    if (this.deliveries.length)
      throw new Error(
        `Expected no notification, got: ${this.deliveries.map((d) => `${d.type} (${d.channel})`).join(', ')}`,
      )
  }
}
