import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Application, Logger } from '@tsootr/core'
import { Database, DatabaseProvider, Migrator, sql } from '@tsootr/database'
import { Queue, QueueProvider, Worker } from '@tsootr/queue'
import { SQL } from 'bun'
import { type ArrayTransport, defineMail, Mailer, MailProvider } from '../src'

const DATABASE_URL = process.env.DATABASE_URL

const receipt = defineMail({
  name: 'billing.receipt',
  build: (_ctx, { ref }: { ref: string }) => ({
    subject: `Receipt ${ref}`,
    text: `Thanks for ${ref}`,
    html: `<img src="cid:logo"><p>Thanks for ${ref}</p>`,
    attachments: [
      { name: 'receipt.pdf', content: new Uint8Array([37, 80, 68, 70]), type: 'application/pdf' },
      { name: 'logo.png', content: new Uint8Array([137, 80, 78, 71]), cid: 'logo' },
    ],
  }),
})

describe.skipIf(!DATABASE_URL)('with @tsootr/queue', () => {
  const name = `tsootr_mail_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  let app: Application
  beforeAll(async () => {
    await admin.unsafe(`create database "${name}"`)
    app = new Application({
      configs: {
        database: { url: Object.assign(new URL(base), { pathname: `/${name}` }).toString() },
        mail: { from: 'billing@shop.test', transport: 'array', queue: 'mail' },
      },
    }).useProviders([DatabaseProvider, QueueProvider, MailProvider])
    app.singleton(Logger, () => Logger.null())
    await app.start()
    await new Migrator(app.resolve(Database), {
      packageMigrations: [{ dir: join(import.meta.dir, '../../queue/migrations'), module: 'queue' }],
    }).migrate()
  })
  afterAll(async () => {
    await app?.shutdown()
    await admin.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.close()
  })

  test('queue(): rendered now, dispatched as tsootr.send_mail on mail.queue, sent by a worker', async () => {
    const mailer = app.resolve(Mailer)
    const db = app.resolve(Database)
    await db.transaction(() => mailer.queue(receipt, { ref: 'INV-7' }, { to: 'ada@example.test' }))
    expect(await db.many(sql`select name, queue from tsootr_jobs`)).toEqual([
      { name: 'tsootr.send_mail', queue: 'mail' },
    ])
    expect((mailer.transport as ArrayTransport).messages).toHaveLength(0)
    expect(await new Worker(app, app.resolve(Queue), { queues: ['mail'] }).drain()).toBe(1)
    const [sent] = (mailer.transport as ArrayTransport).messages
    expect(sent?.subject).toBe('Receipt INV-7')
    expect([...((sent?.attachments[0]?.content as Uint8Array) ?? [])]).toEqual([37, 80, 68, 70])
    expect(sent?.attachments[1]).toMatchObject({ name: 'logo.png', type: 'image/png', cid: 'logo' }) // the job keeps it inline
  })
})
