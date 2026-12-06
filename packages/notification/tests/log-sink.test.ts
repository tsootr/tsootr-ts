import { describe, expect, spyOn, test } from 'bun:test'
import { Application, Logger } from '@tsootr/core'
import { type Channel, NotificationLogSink, Notifier, type Outbound, smsAlerts } from '../src'

/** A channel that records what it would send, and can refuse one number. */
const fakeChannel = (refuse?: string) => {
  const sent: Outbound[] = []
  const channel: Channel = {
    async send(outbound) {
      if (outbound.route === refuse) throw new Error(`refused ${refuse}`)
      sent.push(outbound)
      return undefined
    },
  }
  return { channel, sent }
}

const entry = (message: string) => ({ time: '2026-12-07T10:00:00.000Z', level: 'error' as const, message, fields: {} })

describe('error alerts by SMS', () => {
  test('one short text per batch, to every number, even when one fails', async () => {
    const { channel, sent } = fakeChannel('+33600000000')
    const sink = new NotificationLogSink(channel, ['+33600000000', '+254712345678'])
    const batch = { title: 'Acme · production', entries: [entry('charge failed'), entry('z'.repeat(300))], omitted: 0 }
    await expect(sink.write(batch)).rejects.toThrow('refused +33600000000')
    expect(sent.map((s) => [s.route, s.type, s.message])).toEqual([
      ['+254712345678', 'log.alert', '[Acme · production] ERROR charge failed (+1 more)'],
    ])
    await sink.write({ ...batch, entries: [entry('y'.repeat(300))] }).catch(() => {})
    expect(sent.at(-1)?.message).toHaveLength(160)
  })

  test("smsAlerts(): errors only, the Notifier's sms channel, and at most 4 texts an hour", async () => {
    const { channel, sent } = fakeChannel()
    const target = smsAlerts({ to: ['+254712345678'], waitMs: 5 })
    expect(target).toMatchObject({ type: 'sink', limit: { count: 4, perMs: 3_600_000 } })
    expect(target.level).toBeUndefined() // the logger's default for remote targets: error
    const app = new Application({
      configs: {
        app: { name: 'Acme', env: 'production' },
        log: { targets: [{ type: 'custom', write: () => {} }, target] },
      },
    })
    app.instance(Notifier, new Notifier(app).extend('sms', channel))
    const log = app.resolve(Logger)
    log.warn('slow')
    for (let i = 1; i <= 6; i++) {
      log.error(`failure ${i}`)
      await log.flush()
    }
    expect(sent.map((s) => s.message)).toEqual([
      '[Acme · production] ERROR failure 1',
      '[Acme · production] ERROR failure 2',
      '[Acme · production] ERROR failure 3',
      '[Acme · production] ERROR failure 4',
    ])
  })

  test('without NotificationProvider, the channel comes from notification.sms (here the log driver)', async () => {
    const lines: string[] = []
    const app = new Application({
      configs: {
        app: { name: 'Acme' },
        notification: { sms: { driver: 'log' } },
        log: {
          format: 'json',
          targets: [{ type: 'custom', write: (l: string) => lines.push(l) }, smsAlerts({ to: ['+254712345678'] })],
        },
      },
    })
    const stderr = spyOn(process.stderr, 'write')
    app.resolve(Logger).error('disk full')
    await app.resolve(Logger).flush()
    stderr.mockRestore()
    // the log driver writes the text as a log line; that line is not sent by SMS again
    const logged = lines.map((l) => JSON.parse(l)).find((e) => e.msg === 'notification.logged')
    expect(logged).toMatchObject({ channel: 'sms', to: '+254712345678', message: '[Acme] ERROR disk full' })
    expect(stderr).not.toHaveBeenCalled()
  })
})
