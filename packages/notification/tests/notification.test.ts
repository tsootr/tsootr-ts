import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, ConsoleIO, Logger, Translator } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import {
  AfricasTalkingSms,
  type Channel,
  ChannelError,
  defineNotification,
  MakeNotificationCommand,
  NotificationFake,
  Notifier,
  type Outbound,
  TwilioSms,
  WhatsAppCloud,
} from '../src'

const translator = new Translator(
  { locales: ['en', 'fr'], default: 'en' },
  {
    en: { invoices: { overdue: 'Invoice {ref} is overdue' } },
    fr: { invoices: { overdue: 'La facture {ref} est en retard' } },
  },
)
const app = new Application().instance(Translator, translator).singleton(Logger, () => Logger.null())

/** A channel that keeps what it was given. */
class Recording implements Channel {
  readonly sent: Outbound[] = []
  async send(outbound: Outbound) {
    this.sent.push(outbound)
    return { id: `msg-${this.sent.length}` }
  }
}

const overdue = defineNotification({
  name: 'invoices.overdue',
  messages: {
    sms: ({ t }, { ref }: { ref: string }) => t('invoices.overdue', { ref }),
    whatsapp: (_ctx, { ref }) => ({ template: 'invoice_overdue', params: [ref] }),
  },
})

describe('Notifier', () => {
  test("messages are built in the recipient's locale; default channels are those the recipient can be reached on", async () => {
    const sms = new Recording()
    const notifier = new Notifier(app).extend('sms', sms).extend('whatsapp', new Recording())
    const deliveries = await notifier.send({ phone: '+261341234567', locale: 'fr' }, overdue, { ref: 'F-12' })
    expect(deliveries.map((d) => [d.channel, d.route, d.message])).toEqual([
      ['sms', '+261341234567', 'La facture F-12 est en retard'],
      ['whatsapp', '+261341234567', { template: 'invoice_overdue', params: ['F-12'] }],
    ])
    expect(sms.sent).toHaveLength(0) // without a queue: after the current task
    await Bun.sleep(5)
    expect(sms.sent.map((s) => s.message)).toEqual(['La facture F-12 est en retard'])
  })

  test('via() chooses; errors: no route, a phone that is not E.164, no message, an unknown channel', async () => {
    const notifier = new Notifier(app).extend('sms', new Recording())
    const smsOnly = defineNotification({ ...overdue, via: () => ['sms'] })
    expect((await notifier.send({ phone: '+254712345678' }, smsOnly, { ref: 'A' })).map((d) => d.channel)).toEqual([
      'sms',
    ])
    await expect(notifier.send({ email: 'a@x.test' }, smsOnly, { ref: 'A' })).rejects.toThrow(/no route for sms/)
    await expect(notifier.send({ phone: '0712345678' }, smsOnly, { ref: 'A' })).rejects.toThrow(/E.164/)
    await expect(
      notifier.send({ phone: '+254712345678' }, defineNotification({ ...overdue, via: () => ['push'] }), { ref: 'A' }),
    ).rejects.toThrow(/no message for "push"/)
    const push = defineNotification({ name: 'x.push', messages: { push: () => 'hi' }, via: () => ['push'] })
    await expect(notifier.send({ id: 'u1' }, push, undefined)).rejects.toThrow(/No notification channel "push"/)
    await expect(
      notifier.send(
        { id: 'u1', email: 'a@x.test' },
        defineNotification({ ...overdue, messages: { mail: () => ({ mail: { name: 'm' }, props: {} }) } }),
        { ref: 'A' },
      ),
    ).rejects.toThrow(/@tsootr\/mail/)
  })

  test('NotificationFake builds and records; assertions say what was sent', async () => {
    const fake = new NotificationFake(new Application().instance(Translator, translator))
    await fake.send({ phone: '+254712345678' }, overdue, { ref: 'B-7' })
    fake.assertSent(overdue, (d) => d.channel === 'sms' && d.message === 'Invoice B-7 is overdue')
    expect(() => fake.assertSent('invoices.paid')).toThrow('Expected invoices.paid to be sent')
    expect(() => fake.assertNothingSent()).toThrow(/invoices.overdue \(sms\)/)
  })
})

describe('providers (request shapes, against a local server)', () => {
  const calls: { path: string; headers: Headers; body: string }[] = []
  let reply: unknown = {}
  let status = 200
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls.push({ path: new URL(req.url).pathname, headers: req.headers, body: await req.text() })
      return Response.json(reply, { status })
    },
  })
  const endpoint = `http://localhost:${server.port}`
  afterAll(() => server.stop(true))
  const out = (message: unknown): Outbound => ({ route: '+254712345678', message, type: 't', deliveryId: 'd' })

  test("Africa's Talking: form body with apiKey; a failed recipient status is an error", async () => {
    calls.length = 0
    reply = { SMSMessageData: { Recipients: [{ statusCode: 101, status: 'Success', messageId: 'ATXid_1' }] } }
    const at = new AfricasTalkingSms({ username: 'shop', apiKey: 'k', from: 'SHOP', endpoint })
    expect(await at.send(out('Hi'))).toEqual({ id: 'ATXid_1' })
    expect(calls[0]?.path).toBe('/version1/messaging')
    expect(calls[0]?.headers.get('apikey')).toBe('k')
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      username: 'shop',
      to: '+254712345678',
      message: 'Hi',
      from: 'SHOP',
    })
    reply = { SMSMessageData: { Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber', messageId: 'None' }] } }
    await expect(at.send(out('Hi'))).rejects.toThrow(ChannelError)
  })

  test('Twilio: basic auth, To/From/Body; an HTTP error names the provider and status', async () => {
    calls.length = 0
    reply = { sid: 'SM1' }
    status = 200
    const twilio = new TwilioSms({ accountSid: 'AC1', authToken: 't', from: '+15550001111', endpoint })
    expect(await twilio.send(out('Hi'))).toEqual({ id: 'SM1' })
    expect(calls[0]?.path).toBe('/2010-04-01/Accounts/AC1/Messages.json')
    expect(calls[0]?.headers.get('authorization')).toBe(`Basic ${btoa('AC1:t')}`)
    expect(new URLSearchParams(calls[0]?.body).get('From')).toBe('+15550001111')
    status = 401
    await expect(twilio.send(out('Hi'))).rejects.toThrow(/Twilio answered 401/)
    status = 200
  })

  test('WhatsApp Cloud API: text, or a template with body parameters; number without its plus', async () => {
    calls.length = 0
    reply = { messages: [{ id: 'wamid.1' }] }
    const wa = new WhatsAppCloud({ phoneNumberId: '123', accessToken: 'tok', endpoint, defaultLanguage: 'fr' })
    expect(await wa.send(out('Bonjour'))).toEqual({ id: 'wamid.1' })
    await wa.send(out({ template: 'invoice_overdue', params: ['F-12'] }))
    expect(calls.map((c) => c.path)).toEqual(['/v21.0/123/messages', '/v21.0/123/messages'])
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer tok')
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      messaging_product: 'whatsapp',
      to: '254712345678',
      type: 'text',
      text: { body: 'Bonjour' },
    })
    expect(JSON.parse(calls[1]?.body ?? '').template).toEqual({
      name: 'invoice_overdue',
      language: { code: 'fr' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'F-12' }] }],
    })
  })
})

describe('make:notification', () => {
  const root = mkdtempSync(join(tmpdir(), 'tsootr-notification-'))
  mkdirSync(join(root, 'modules/invoices'), { recursive: true })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('writes modules/<m>/notifications/<name>.ts named <module>.<name>', () => {
    const io = new (class extends ConsoleIO {
      override write() {}
      override error() {}
    })()
    const a = new Application({ root }).instance(ConsoleIO, io)
    const code = runInContext({ app: a, scope: a.createScope() }, () =>
      new MakeNotificationCommand().handle({ module: 'invoices', name: 'InvoiceOverdue', force: false } as never),
    )
    expect(code).toBe(0)
    const file = readFileSync(join(root, 'modules/invoices/notifications/invoice-overdue.ts'), 'utf8')
    expect(file).toContain("name: 'invoices.invoice_overdue'")
  })
})
