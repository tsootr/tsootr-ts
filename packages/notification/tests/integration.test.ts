import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Application, Logger } from '@tsootr/core'
import { Database, DatabaseProvider, Migrator, sql } from '@tsootr/database'
import { type ArrayTransport, defineMail, Mailer, MailProvider } from '@tsootr/mail'
import { Queue, QueueProvider, Worker } from '@tsootr/queue'
import { SQL } from 'bun'
import { type Channel, defineNotification, NotificationProvider, Notifier, type Outbound } from '../src'

const DATABASE_URL = process.env.DATABASE_URL

class Recording implements Channel {
  readonly sent: Outbound[] = []
  async send(outbound: Outbound) {
    this.sent.push(outbound)
    return { id: `AT-${this.sent.length}` }
  }
}

const receiptMail = defineMail({
  name: 'billing.receipt',
  build: (_ctx, { ref }: { ref: string }) => ({ subject: `Receipt ${ref}`, text: `Paid: ${ref}` }),
})
const paid = defineNotification({
  name: 'billing.paid',
  messages: {
    sms: (_ctx, { ref }: { ref: string }) => `Payment received for ${ref}`,
    mail: (_ctx, { ref }) => ({ mail: receiptMail, props: { ref } }),
    database: (_ctx, { ref }) => ({ ref }),
  },
})

describe.skipIf(!DATABASE_URL)('with database, queue and mail', () => {
  const name = `tsootr_notif_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  let app: Application
  let db: Database
  const sms = new Recording()
  const customer = { id: 'u1', email: 'ada@example.test', phone: '+254712345678', name: 'Ada' }

  beforeAll(async () => {
    await admin.unsafe(`create database "${name}"`)
    app = new Application({
      configs: {
        database: { url: Object.assign(new URL(base), { pathname: `/${name}` }).toString() },
        mail: { from: 'billing@shop.test', transport: 'array' },
      },
    }).useProviders([DatabaseProvider, QueueProvider, MailProvider, NotificationProvider])
    app.singleton(Logger, () => Logger.null())
    await app.start()
    db = app.resolve(Database)
    // the provider registered the notification migration at boot; the queue's comes from its folder
    await new Migrator(db, {
      packageMigrations: [
        { dir: join(import.meta.dir, '../../queue/migrations'), module: 'queue' },
        { dir: join(import.meta.dir, '../migrations'), module: 'notification' },
      ],
    }).migrate()
    app.resolve(Notifier).extend('sms', sms)
  })
  afterAll(async () => {
    await app?.shutdown()
    await admin.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.close()
  })

  test('one send: inbox row and records in the transaction; sms and mail delivered by workers; records settled', async () => {
    await db.transaction(() => app.resolve(Notifier).send(customer, paid, { ref: 'INV-9' }))
    expect(await db.many(sql`select name from tsootr_jobs order by name`)).toEqual([
      { name: 'tsootr.send_mail' },
      { name: 'tsootr.send_notification' },
    ])
    expect(await new Worker(app, app.resolve(Queue)).drain()).toBe(2)
    expect(sms.sent.map((s) => [s.route, s.message])).toEqual([['+254712345678', 'Payment received for INV-9']])
    expect((app.resolve(Mailer).transport as ArrayTransport).messages.map((m) => m.subject)).toEqual(['Receipt INV-9'])
    expect(
      await db.many(sql`select channel, status, provider_id from tsootr_notification_deliveries order by channel`),
    ).toEqual([
      { channel: 'database', status: 'sent', providerId: null },
      { channel: 'mail', status: 'queued', providerId: null },
      { channel: 'sms', status: 'sent', providerId: 'AT-1' },
    ])
  })

  test('the inbox: newest first, unread filter, markRead only for the recipient', async () => {
    const notifier = app.resolve(Notifier)
    await notifier.send({ id: 'u1' }, paid, { ref: 'INV-10' })
    const inbox = await notifier.inbox('u1')
    expect(inbox.map((i) => i.data)).toEqual([{ ref: 'INV-10' }, { ref: 'INV-9' }])
    expect(inbox[0]).toMatchObject({ type: 'billing.paid', readAt: null, createdAt: expect.any(Date) })
    expect(await notifier.markRead('someone-else', 'all')).toBe(0)
    expect(await notifier.markRead('u1', [inbox[0]?.id as string])).toBe(1)
    expect((await notifier.inbox('u1', { unread: true })).map((i) => i.data)).toEqual([{ ref: 'INV-9' }])
  })

  test('a rollback leaves no inbox row, no record and no job', async () => {
    await db.exec(sql`truncate tsootr_notifications, tsootr_notification_deliveries, tsootr_jobs`)
    await db
      .transaction(async () => {
        await app.resolve(Notifier).send(customer, paid, { ref: 'INV-11' })
        throw new Error('rollback')
      })
      .catch(() => {})
    const count = async (table: string) => db.value<number>(sql`select count(*)::int from ${sql.ident(table)}`)
    expect([
      await count('tsootr_notifications'),
      await count('tsootr_notification_deliveries'),
      await count('tsootr_jobs'),
    ]).toEqual([0, 0, 0])
  })
})
