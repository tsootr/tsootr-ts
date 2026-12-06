import { afterEach, describe, expect, test } from 'bun:test'
import { Application, Event, EventBus, inject, Logger, Money } from '../src'
import { runInContext, type TransactionHooks } from '../src/internal'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const assertType = <_T extends true>() => {}
const tick = () => new Promise((r) => setTimeout(r, 5))

class BookingDepositPaid extends Event<{ bookingId: string; amount: Money }>('booking.deposit_paid') {}
class OperatorVerified extends Event<{ operatorId: string }>('operator.verified') {}
class ClaimOpened extends Event<{ claimId: string }>('claim.opened') {}
class ClaimEscalated extends Event<{ claimId: string }>('claim.escalated') {}

const recorded: string[] = []

@inject.singleton()
class BadgeService {
  async recompute(operatorId: string) {
    recorded.push(`badge ${operatorId}`)
  }
}

@inject(BadgeService)
class UpdateReliabilityBadgeListener {
  constructor(private badges: BadgeService) {}
  async handle({ operatorId }: OperatorVerified['payload']) {
    await this.badges.recompute(operatorId)
  }
}

@inject()
class NotifyStaffListener {
  handle({ claimId }: ClaimOpened['payload']) {
    recorded.push(`staff ${claimId}`)
  }
}

let app: Application
afterEach(async () => {
  recorded.length = 0
  await app?.shutdown()
})
/** An app whose listeners are registered explicitly, as a module's provider does. */
const start = async () => {
  app = await new Application().start()
  app
    .resolve(EventBus)
    .listen(OperatorVerified, UpdateReliabilityBadgeListener, { queued: true })
    .listen([ClaimOpened, ClaimEscalated], NotifyStaffListener)
  return app.resolve(EventBus)
}

describe('events', () => {
  test('the payload is typed on the event', () => {
    assertType<Equal<OperatorVerified['payload'], { operatorId: string }>>()
    expect(BookingDepositPaid.eventName).toBe('booking.deposit_paid')
  })

  test('closure listeners, in order; on() returns an unsubscribe', async () => {
    const bus = await start()
    const off = bus.on(BookingDepositPaid, ({ bookingId, amount }) => {
      recorded.push(`a ${bookingId} ${amount.toDecimal()}`)
    })
    bus.on(BookingDepositPaid, () => {
      recorded.push('b')
    })
    await bus.emit(BookingDepositPaid, { bookingId: 'b1', amount: Money.of(66000n, 'EUR') })
    off()
    await bus.emit(BookingDepositPaid, { bookingId: 'b2', amount: Money.of(1n, 'EUR') })
    expect(recorded).toEqual(['a b1 660.00', 'b', 'b'])
  })

  test('a class listener registered for several events', async () => {
    const bus = await start()
    await bus.emit(ClaimOpened, { claimId: 'c1' })
    await bus.emit(ClaimEscalated, { claimId: 'c1' })
    expect(recorded).toEqual(['staff c1', 'staff c1'])
    expect(
      bus
        .listeners()
        .get(ClaimOpened)
        ?.map((l) => l.cls),
    ).toEqual([NotifyStaffListener])
  })

  test('a synchronous listener error reaches the emitter (so it can roll the transaction back)', async () => {
    const bus = await start()
    class Failing extends Event<{ n: number }>('test.failing') {}
    bus.on(Failing, () => {
      throw new Error('listener failed')
    })
    await expect(bus.emit(Failing, { n: 1 })).rejects.toThrow('listener failed')
  })

  test('queued listeners run after the emitter returned, with DI, in their own scope', async () => {
    const bus = await start()
    await bus.emit(OperatorVerified, { operatorId: 'op1' })
    expect(recorded).toEqual([]) // not yet
    await tick()
    expect(recorded).toEqual(['badge op1'])
  })

  test('queued listeners wait for the transaction to commit (and never run on rollback)', async () => {
    const bus = await start()
    const committed: (() => unknown)[] = []
    const tx: TransactionHooks = { afterCommit: (fn) => committed.push(fn) }
    await runInContext({ app, scope: app.createScope(), tx }, () => bus.emit(OperatorVerified, { operatorId: 'op2' }))
    await tick()
    expect(recorded).toEqual([]) // held by the transaction
    for (const fn of committed) await fn()
    expect(recorded).toEqual(['badge op2'])
  })

  test('with @tsootr/queue installed, queued listeners go to its dispatcher', async () => {
    const bus = await start()
    const jobs: string[] = []
    bus.dispatchQueued = ({ listener: cls, event, payload, options }) => {
      jobs.push(`${cls.name} ${event.eventName} ${JSON.stringify(payload)} queued=${options.queued}`)
    }
    await bus.emit(OperatorVerified, { operatorId: 'op3' })
    await tick()
    expect(jobs).toEqual(['UpdateReliabilityBadgeListener operator.verified {"operatorId":"op3"} queued=true'])
    expect(recorded).toEqual([])
  })

  test('a failing queued listener is logged, not thrown at the emitter', async () => {
    const lines: string[] = []
    app = new Application()
    app.swap(Logger, new Logger({ write: (l) => lines.push(l) }))
    await app.start()
    class Flaky extends Event<{ id: string }>('test.flaky') {}
    @inject()
    class FlakyListener {
      handle() {
        throw new Error('partner API down')
      }
    }
    const bus = app.resolve(EventBus).listen(Flaky, FlakyListener, { queued: true })
    await bus.emit(Flaky, { id: 'x' })
    await tick()
    const entry = JSON.parse(lines[0] ?? '{}')
    expect(entry).toMatchObject({
      level: 'error',
      msg: 'Queued listener FlakyListener failed for test.flaky',
      listener: 'FlakyListener',
    })
    expect(entry.error.message).toBe('partner API down')
  })

  test('listeners belong to one application: another app does not see them', async () => {
    await start()
    const other = await new Application().start()
    try {
      expect(other.resolve(EventBus).listeners().size).toBe(0)
    } finally {
      await other.shutdown()
    }
  })
})
