import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Application, Clock, FakeClock, Logger, TsootrError } from '@tsootr/core'
import {
  buildSchedule,
  Cron,
  defineJob,
  localTime,
  Queue,
  QueueFake,
  type ScheduleBuilder,
  type ScheduleEntry,
  Scheduler,
  schedule,
} from '../src'
import { describeDb, queueApp } from './support'

const at = (iso: string) => new Date(iso)

describe('Cron', () => {
  test('fields, lists, ranges, steps, names; Sunday is 0 or 7', () => {
    const local = (iso: string) => localTime(new Date(iso))
    expect(new Cron('*/15 * * * *').matches(local('2027-05-14T08:45:00Z'))).toBe(true)
    expect(new Cron('*/15 * * * *').matches(local('2027-05-14T08:46:00Z'))).toBe(false)
    expect(new Cron('0 9-17/4 * * mon-fri').matches(local('2027-05-14T13:00:00Z'))).toBe(true) // a Friday
    expect(new Cron('0 9-17/4 * * mon-fri').matches(local('2027-05-15T13:00:00Z'))).toBe(false) // Saturday
    expect(new Cron('0 0 * * 7').matches(local('2027-05-16T00:00:00Z'))).toBe(true) // Sunday
    expect(new Cron('0 0 1,15 jan *').matches(local('2027-01-15T00:00:00Z'))).toBe(true)
  })

  test('day of month OR day of week when both are restricted (as in cron)', () => {
    const c = new Cron('0 0 13 * 5')
    expect(c.matches(localTime(at('2027-05-13T00:00:00Z')))).toBe(true) // the 13th, a Thursday
    expect(c.matches(localTime(at('2027-05-14T00:00:00Z')))).toBe(true) // a Friday
    expect(c.matches(localTime(at('2027-05-15T00:00:00Z')))).toBe(false)
  })

  test('invalid expressions say why', () => {
    expect(() => new Cron('* * *')).toThrow(/needs 5 fields/)
    expect(() => new Cron('61 * * * *')).toThrow(/minute "61" is not in 0–59/)
    expect(() => new Cron('* * * * funday')).toThrow(TsootrError)
    expect(() => new Cron('5-1 * * * *')).toThrow(/backwards/)
  })

  test('next(): in a time zone, across months, and over a DST change', () => {
    expect(new Cron('0 8 * * *').next(at('2027-05-14T05:30:00Z'), 'Africa/Nairobi')?.toISOString()).toBe(
      '2027-05-15T05:00:00.000Z',
    )
    // Paris goes to summer time on 2027-03-28: 09:00 is 07:00Z that day
    expect(new Cron('0 9 * * *').next(at('2027-03-27T09:00:00Z'), 'Europe/Paris')?.toISOString()).toBe(
      '2027-03-28T07:00:00.000Z',
    )
    expect(new Cron('0 0 29 2 *').next(at('2027-03-01T00:00:00Z'))?.toISOString()).toBe('2028-02-29T00:00:00.000Z')
  })
})

const report = defineJob({ name: 'reports.send_daily', handle() {} })
const digest = defineJob({ name: 'digests.send', handle(_ctx, _p: { week: number }) {} })
const ran: string[] = []
let fake: QueueFake

function scheduler(define: (s: ScheduleBuilder) => void, env = 'production') {
  const app = new Application({ configs: { app: { env } } })
  app.singleton(Logger, () => Logger.null())
  app.swap(Clock, new FakeClock('UTC', '2027-05-15T05:00:00Z'))
  fake = new QueueFake()
  return new Scheduler(app, fake, buildSchedule([schedule(define)]), { timezone: 'UTC' })
}
beforeEach(() => {
  ran.length = 0
})

describe('schedule()', () => {
  test('dailyAt in a time zone: 08:00 in Nairobi is 05:00Z; the job is dispatched, not run', async () => {
    const s = scheduler((s) => {
      s.job(digest, { week: 19 }).dailyAt('08:00').timezone('Africa/Nairobi')
    })
    expect((await s.runDue(at('2027-05-15T05:00:00Z'))).map((r) => r.status)).toEqual(['dispatched'])
    fake.assertDispatched(digest, (p) => p.week === 19)
    expect(await s.runDue(at('2027-05-15T08:00:00Z'))).toEqual([])
  })

  test('helpers and their descriptions; job entries are named after the job', () => {
    const s = scheduler((s) => {
      s.job(report).weeklyOn('monday', '07:00')
      s.call('cache.prune', () => {}).hourly()
      s.job(digest, { week: 1 }).twiceDaily('08:00', '18:30').as('digests.twice')
    })
    expect(s.entries.map((e: ScheduleEntry) => [e.name, e.description])).toEqual([
      ['reports.send_daily', 'mondays 07:00'],
      ['cache.prune', 'hourly'],
      ['digests.twice', 'daily 08:00 and 18:30'],
    ])
    expect(s.next(s.entries[0] as ScheduleEntry, at('2027-05-15T05:00:00Z'))?.toISOString()).toBe(
      '2027-05-17T07:00:00.000Z',
    )
  })

  test('names are unique across modules', () => {
    expect(() =>
      buildSchedule([schedule((s) => s.job(report).daily()), schedule((s) => s.job(report).hourly())]),
    ).toThrow(/Two schedule entries are named "reports.send_daily"/)
  })

  test('weekdays(), between(), when(), environments()', async () => {
    let enabled = false
    const s = scheduler((s) => {
      s.call('weekdays', () => ran.push('weekdays')).weekdays()
      s.call('office', () => ran.push('office')).between('08:00', '20:00')
      s.call('flag', () => ran.push('flag')).when(() => enabled)
      s.call('prod', () => ran.push('prod')).environments(['production'])
      s.call('staging', () => ran.push('staging')).environments(['staging'])
    })
    await s.runDue(at('2027-05-15T05:00:00Z')) // Saturday, 05:00
    expect(ran).toEqual(['prod'])
    ran.length = 0
    enabled = true
    await s.runDue(at('2027-05-17T09:00:00Z')) // Monday, 09:00
    expect(ran.sort()).toEqual(['flag', 'office', 'prod', 'weekdays'])
  })

  test('inline tasks get a schedule Context; a failure is reported, not thrown', async () => {
    const s = scheduler((s) => {
      s.call('reads-clock', (ctx) => ran.push(`${ctx.kind} ${ctx.get(Clock).now().toISOString()}`))
      s.call('breaks', () => {
        throw new Error('nope')
      })
    })
    const runs = await s.runDue()
    expect(ran).toEqual(['schedule 2027-05-15T05:00:00.000Z'])
    expect(runs.map((r) => [r.name, r.status, r.error])).toEqual([
      ['reads-clock', 'ok', undefined],
      ['breaks', 'failed', 'nope'],
    ])
  })

  test('no overlap by default: a job still waiting, or a task still running, is skipped', async () => {
    let release = () => {}
    const s = scheduler((s) => {
      s.job(report)
      s.call('slow', () => new Promise<void>((r) => (release = r)))
      s.job(digest, { week: 1 }).allowOverlap()
    })
    const first = s.runDue(at('2027-05-15T05:00:00Z'))
    await Bun.sleep(5)
    const second = await s.runDue(at('2027-05-15T05:01:00Z'))
    expect(second.map((r) => [r.name, r.status])).toEqual([
      ['reports.send_daily', 'skipped'],
      ['slow', 'skipped'],
      ['digests.send', 'dispatched'],
    ])
    release()
    await first
    fake.assertCount(report, 1)
    fake.assertCount(digest, 2)
  })
})

describeDb('RFC 0006 §6: one scheduler fires', () => {
  let t: Awaited<ReturnType<typeof queueApp>>
  beforeAll(async () => {
    t = await queueApp()
  })
  afterAll(() => t?.drop())

  test('only the holder of the tsootr:scheduler advisory lock leads; another takes over when it stops', async () => {
    const make = () => new Scheduler(t.app, t.app.resolve(Queue), [])
    const [a, b] = [make(), make()]
    expect(await a.tryLead()).toBe(true)
    expect(await a.tryLead()).toBe(true) // still held
    expect(await b.tryLead()).toBe(false)
    await a.stop()
    expect(await b.tryLead()).toBe(true)
    await b.stop()
  })
})
