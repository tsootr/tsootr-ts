import { afterAll, beforeAll, expect, test } from 'bun:test'
import { BasicMetrics, type MetricPoint, Metrics } from '@tsootr/core'
import { defineJob, Queue, Worker } from '../src'
import { describeDb, queueApp } from './support'

const ok = defineJob({ name: 'reports.build_report', queue: 'reports', handle: async () => {} })
const broken = defineJob({
  name: 'reports.send_report',
  queue: 'reports',
  maxAttempts: 1,
  handle: async () => {
    throw new Error('smtp down')
  },
})

describeDb('queue metrics', () => {
  let t: Awaited<ReturnType<typeof queueApp>>
  const metrics = new BasicMetrics()
  const point = async (name: string, where: Record<string, unknown>) =>
    (await metrics.collect()).find(
      (p) => p.name === name && Object.entries(where).every(([k, v]) => p.attributes[k] === v),
    ) as (MetricPoint & { value?: number; count?: number }) | undefined

  beforeAll(async () => {
    t = await queueApp({ jobs: [ok, broken] as never[] }, (app) => app.instance(Metrics, metrics))
  })
  afterAll(() => t?.drop())

  test('gauges per queue: jobs ready, and the age of the oldest ready job (seconds)', async () => {
    const queue = t.app.resolve(Queue)
    await queue.dispatch(ok, undefined)
    await queue.dispatch(ok, undefined)
    await queue.dispatch(ok, undefined, { delay: '1h' }) // not ready: not counted
    expect((await point('tsootr.queue.depth', { 'messaging.destination.name': 'reports' }))?.value).toBe(2)
    expect((await point('tsootr.queue.depth', { 'messaging.destination.name': 'default' }))?.value).toBe(0)
    expect(
      (await point('tsootr.queue.oldest.age', { 'messaging.destination.name': 'reports' }))?.value,
    ).toBeGreaterThanOrEqual(0)
  })

  test('each processed job: messaging.process.duration with the queue, job name and outcome', async () => {
    await t.reset()
    const queue = t.app.resolve(Queue)
    await queue.dispatch(ok, undefined)
    await queue.dispatch(broken, undefined)
    await new Worker(t.app, queue, { queues: ['reports'] }).drain()
    const attrs = { 'messaging.system': 'tsootr', 'messaging.destination.name': 'reports' }
    expect(
      (
        await point('messaging.process.duration', {
          ...attrs,
          'tsootr.job.name': 'reports.build_report',
          'tsootr.job.outcome': 'success',
        })
      )?.count,
    ).toBe(1)
    expect(
      (
        await point('messaging.process.duration', {
          ...attrs,
          'tsootr.job.name': 'reports.send_report',
          'tsootr.job.outcome': 'failed',
        })
      )?.count,
    ).toBe(1)
  })
})
