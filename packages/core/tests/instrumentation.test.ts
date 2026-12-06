import { expect, test } from 'bun:test'
import { Application, Event, EventBus, Instrumentation, type Observation } from '../src'
import { runInContext } from '../src/internal'

test('nothing observes: inactive, and the data closure is never called', () => {
  const i = new Instrumentation()
  let built = 0
  i.report('query', () => {
    built++
    return {}
  })
  expect([i.active, built]).toEqual([false, 0])
})

test('an observation carries the unit of work from the context; batch overrides it; unsubscribe stops it', () => {
  const app = new Application()
  const i = app.resolve(Instrumentation)
  const seen: Observation[] = []
  const off = i.observe((o) => seen.push(o))
  i.observe(() => {
    throw new Error('a broken observer is ignored')
  })
  runInContext({ app, scope: app, requestId: 'r1', traceId: '', userId: 42 }, () =>
    i.report('query', () => ({ sql: 'select 1' })),
  )
  i.report('job', () => ({ status: 'processed' }), { requestId: 'job:1', jobId: '1' })
  expect(seen).toEqual([
    { kind: 'query', at: expect.any(Number), requestId: 'r1', userId: '42', data: { sql: 'select 1' } },
    { kind: 'job', at: expect.any(Number), requestId: 'job:1', jobId: '1', data: { status: 'processed' } },
  ])
  off()
  i.report('query', () => ({}))
  expect(seen).toHaveLength(2)
})

class OrderShipped extends Event<{ orderId: string }>('order.shipped') {}

test('EventBus.emit reports the event, its payload and its listener count', async () => {
  const app = new Application()
  const seen: Observation[] = []
  app.resolve(Instrumentation).observe((o) => seen.push(o))
  app.resolve(EventBus).on(OrderShipped, () => {})
  await app.resolve(EventBus).emit(OrderShipped, { orderId: 'o1' })
  expect(seen.map((o) => o.data)).toEqual([
    { name: 'order.shipped', class: 'OrderShipped', payload: { orderId: 'o1' }, listeners: 1, queued: [] },
  ])
})
