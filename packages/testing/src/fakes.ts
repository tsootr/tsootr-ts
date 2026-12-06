import { expect } from 'bun:test'
import { type AnyEventClass, type Application, Clock, EventBus, type EventClass, Logger } from '@tsootr/core'
import type { MailFake } from '@tsootr/mail'
import type { NotificationFake } from '@tsootr/notification'
import type { QueueFake } from '@tsootr/queue'
import type { StorageFake } from '@tsootr/storage'

type Recorded = { event: AnyEventClass; payload: unknown }

/** An `EventBus` that records emitted events instead of running their listeners. */
export class EventFake extends EventBus {
  readonly emitted: Recorded[] = []

  constructor(app: Application) {
    super(app, Logger.null())
  }

  override async emit<P>(event: EventClass<P>, payload: P): Promise<void> {
    this.emitted.push({ event, payload })
  }

  /** The payloads of one event class, in emit order. */
  of<P>(event: EventClass<P>): P[] {
    return this.emitted.filter((e) => e.event === event).map((e) => e.payload as P)
  }

  assertEmitted<P>(event: EventClass<P>, predicate?: (payload: P) => boolean): void {
    const matching = this.of(event).filter((payload) => !predicate || predicate(payload))
    expect(
      matching.length,
      `expected ${event.eventName} to be emitted${predicate ? ' (matching the predicate)' : ''}`,
    ).toBeGreaterThan(0)
  }

  assertNotEmitted<P>(event: EventClass<P>): void {
    expect(this.of(event).length, `expected ${event.eventName} not to be emitted`).toBe(0)
  }

  assertNothingEmitted(): void {
    expect(this.emitted.map((e) => e.event.eventName)).toEqual([])
  }
}

/** The fakes `testApp({ fakes })` can install, available as `t.<name>` in each test. */
export type TestFakes = {
  events: EventFake
  queue: QueueFake
  mail: MailFake
  notify: NotificationFake
  storage: StorageFake
}

/**
 * How each fake is installed: built and swapped in for the test (`app.restoreSwaps()` undoes it). The package is
 * imported only when its fake is asked for, so an app without @tsootr/mail can still fake its events.
 */
const installers: { [K in keyof TestFakes]: (app: Application) => Promise<TestFakes[K]> } = {
  events: async (app) => {
    const fake = new EventFake(app)
    app.swap(EventBus, fake)
    return fake
  },
  queue: async (app) => {
    const { Queue, QueueFake } = await peer<typeof import('@tsootr/queue')>('@tsootr/queue')
    const fake = new QueueFake(app.resolve(Clock))
    fake.register(...app.resolve(Queue).registered())
    app.swap(Queue, fake)
    return fake
  },
  mail: async (app) => {
    const { Mailer, MailFake } = await peer<typeof import('@tsootr/mail')>('@tsootr/mail')
    const fake = new MailFake(app)
    app.swap(Mailer, fake)
    return fake
  },
  notify: async (app) => {
    const { Notifier, NotificationFake } = await peer<typeof import('@tsootr/notification')>('@tsootr/notification')
    const fake = new NotificationFake(app)
    app.swap(Notifier, fake)
    return fake
  },
  storage: async (app) => (await peer<typeof import('@tsootr/storage')>('@tsootr/storage')).installStorageFake(app),
}

/** Install the fake `name` in `app`. */
export async function installFake<K extends keyof TestFakes>(app: Application, name: K): Promise<TestFakes[K]> {
  const install = installers[name]
  if (!install)
    throw new Error(`testApp(): no fake named "${String(name)}" (fakes: ${Object.keys(installers).join(', ')})`)
  return install(app)
}

/** An optional peer, imported by name; a clear error when it is not installed. */
export async function peer<M>(name: string): Promise<M> {
  try {
    return (await import(name)) as M
  } catch (error) {
    throw new Error(`testApp(): this needs ${name}, which is not installed`, { cause: error })
  }
}
