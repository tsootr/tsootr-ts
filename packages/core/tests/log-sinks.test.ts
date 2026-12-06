import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { Application, formatAlert, type LogBatch, Logger, type LogSink } from '../src'

/** A sink that records every batch it gets. */
const recorder = () => {
  const batches: LogBatch[] = []
  const sink: LogSink = {
    async write(batch) {
      batches.push(batch)
    },
  }
  return { sink, batches }
}

const quiet = { type: 'custom' as const, write: () => {} }
const stderr = spyOn(process.stderr, 'write')
afterEach(() => stderr.mockClear())

describe('remote log destinations (RFC 0003, log.*)', () => {
  test('a sink gets redacted entries in batches, at level error by default, with the title', async () => {
    const { sink, batches } = recorder()
    const log = new Logger({ title: 'Acme · test', targets: [quiet, { type: 'sink', sink, waitMs: 10 }] })
    log.warn('slow')
    log.error('charge failed', { invoiceId: 'inv_1', password: 'hunter2' })
    log.error('charge failed again')
    expect(batches).toEqual([]) // never sent from log() itself
    await Bun.sleep(30)
    expect(batches).toHaveLength(1)
    expect(batches[0]?.title).toBe('Acme · test')
    expect(batches[0]?.omitted).toBe(0)
    expect(batches[0]?.entries.map((e) => [e.level, e.message])).toEqual([
      ['error', 'charge failed'],
      ['error', 'charge failed again'],
    ])
    expect(batches[0]?.entries[0]?.fields).toEqual({ invoiceId: 'inv_1', password: '[redacted]' })
  })

  test('max per batch, a bounded queue and the rate limit: what is left out is counted, never lost silently', async () => {
    const { sink, batches } = recorder()
    const log = new Logger({
      targets: [quiet, { type: 'sink', sink, max: 2, queue: 3, limit: { count: 1, perMs: 80 }, waitMs: 5 }],
    })
    for (let i = 1; i <= 5; i++) log.error(`e${i}`)
    await log.flush()
    // the queue kept the last 3 (2 dropped); the batch holds 2 of them and counts the other 3
    expect(batches.map((b) => [b.entries.map((e) => e.message), b.omitted])).toEqual([[['e3', 'e4'], 3]])

    log.error('e6')
    log.error('e7')
    await log.flush() // over the limit: nothing is sent yet
    expect(batches).toHaveLength(1)
    await Bun.sleep(120) // a slot frees: both go as one batch
    expect(batches.map((b) => b.entries.map((e) => e.message))).toEqual([
      ['e3', 'e4'],
      ['e6', 'e7'],
    ])
  })

  test('a failing sink never throws into the app, and warns on stderr at most once a minute', async () => {
    const failing: LogSink = {
      async write() {
        throw new Error('discord answered 500')
      },
    }
    const log = new Logger({
      targets: [quiet, { type: 'sink', sink: failing, name: 'ops', limit: { count: 9, perMs: 1 } }],
    })
    log.error('one')
    await log.flush()
    log.error('two')
    await log.flush()
    const warnings = stderr.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('log destination'))
    expect(warnings).toEqual(['[tsootr] log destination "ops" failed: discord answered 500\n'])
  })

  test('what a sink logs while it sends goes to the other targets, never back to it', async () => {
    const lines: string[] = []
    const batches: LogBatch[] = []
    const log: Logger = new Logger({
      format: 'json',
      targets: [
        { type: 'custom', write: (l) => lines.push(l) },
        {
          type: 'sink',
          sink: {
            async write(batch) {
              batches.push(batch)
              log.error('sink.retrying') // a sink that logs its own trouble
            },
          },
        },
      ],
    })
    log.error('boom')
    await log.flush()
    await log.flush()
    expect(batches.flatMap((b) => b.entries.map((e) => e.message))).toEqual(['boom'])
    expect(lines.map((l) => JSON.parse(l).msg)).toEqual(['boom', 'sink.retrying'])
  })

  test('a sink function is built from the app on the first entry; shutting the app down sends what waits', async () => {
    const { sink, batches } = recorder()
    let built = 0
    const app = new Application({
      configs: {
        app: { name: 'Acme', env: 'test' },
        log: {
          targets: [
            quiet,
            {
              type: 'sink',
              waitMs: 60_000,
              sink: (container: Application) => {
                built++
                expect(container).toBe(app)
                return sink
              },
            },
          ],
        },
      },
    })
    await app.start()
    const log = app.resolve(Logger)
    log.info('not for alerts')
    log.error('worker crashed')
    expect(built).toBe(0)
    await app.shutdown()
    expect(built).toBe(1)
    expect(batches.map((b) => [b.title, b.entries.map((e) => e.message)])).toEqual([
      ['Acme · test', ['worker crashed']],
    ])
  })
})

describe('Discord and Slack', () => {
  test('one message per batch, cut to the service limit, mentions off; a refusal is a warning', async () => {
    const bodies: Record<string, unknown>[] = []
    let status = 204
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push((await req.json()) as Record<string, unknown>)
        return new Response(null, { status })
      },
    })
    const url = `http://localhost:${server.port}/hook`
    const log = new Logger({
      title: 'Acme · production',
      targets: [quiet, { type: 'discord', url }, { type: 'slack', url, level: 'warn' }],
    })
    log.warn('slow') // Slack only
    log.error('charge failed', { invoiceId: 'inv_1', error: new TypeError('card declined') })
    for (let i = 0; i < 40; i++) log.error(`noise ${i}`, { detail: 'x'.repeat(150) })
    await log.flush()

    const discord = bodies.find((b) => 'content' in b) as { content: string; allowed_mentions: unknown }
    const slack = bodies.find((b) => 'text' in b) as { text: string }
    expect(discord.allowed_mentions).toEqual({ parse: [] })
    expect(discord.content.length).toBeLessThanOrEqual(2000)
    expect(discord.content).toStartWith('**Acme · production**\n```\nERROR ')
    expect(discord.content).toContain('charge failed\n  invoiceId=inv_1\n  error=TypeError: card declined')
    expect(discord.content).toMatch(/\n```\n\+\d+ more not shown$/)
    expect(slack.text).toContain('WARN ')
    expect(slack.text).toContain('slow')

    status = 500
    log.error('again')
    await log.flush()
    const warnings = stderr.mock.calls.map((c) => String(c[0]))
    expect(warnings).toContain('[tsootr] log destination "discord" failed: Discord answered 500\n')
    expect(warnings.join('')).not.toContain(url) // the webhook URL is a secret
    server.stop(true)
  })

  test('formatAlert: one short line for SMS, with what else happened', () => {
    const entry = (message: string) => ({
      time: '2026-12-07T10:00:00.000Z',
      level: 'error' as const,
      message,
      fields: {},
    })
    const batch: LogBatch = { title: 'Acme · production', entries: [entry('charge failed'), entry('x')], omitted: 2 }
    expect(formatAlert(batch, { maxLength: 160, style: 'short' })).toBe(
      '[Acme · production] ERROR charge failed (+3 more)',
    )
    const long = formatAlert({ ...batch, entries: [entry('y'.repeat(300))] }, { maxLength: 160, style: 'short' })
    expect(long).toHaveLength(160)
    expect(long).toEndWith('… (+2 more)')
  })
})
