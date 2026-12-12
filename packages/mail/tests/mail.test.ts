import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, ConsoleIO, Logger, Translator } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import {
  ArrayTransport,
  BrevoTransport,
  defineMail,
  html,
  htmlToText,
  inlineCss,
  Mailer,
  MailFake,
  MakeMailCommand,
  PostmarkTransport,
  ResendTransport,
  sendSmtp,
  toMime,
} from '../src'
import { address } from '../src/message'

const translator = new Translator(
  { locales: ['en', 'fr'], default: 'en' },
  {
    en: { users: { welcome: { subject: 'Welcome {name}', body: 'Your account is ready.' } } },
    fr: { users: { welcome: { subject: 'Bienvenue {name}', body: 'Votre compte est prêt.' } } },
  },
)
const app = new Application().instance(Translator, translator).singleton(Logger, () => Logger.null())

const welcome = defineMail({
  name: 'users.welcome',
  build: ({ t }, { name }: { name: string }) => ({
    subject: t('users.welcome.subject', { name }),
    html: html`<html><head><style>.lead{color:#0f766e}</style></head><body><p class="lead">${t('users.welcome.body')}</p><p>${name}</p></body></html>`,
    attachments: [{ name: 'a.csv', content: 'a,b\n1,2\n', type: 'text/csv' }],
  }),
  preview: () => ({ name: 'Ada' }),
})
const transport = new ArrayTransport()
const mailer = () => new Mailer(app, { from: { address: 'hello@starter.test', name: 'Starter' } }, transport)

describe('html templates', () => {
  test('values are escaped; nested templates, arrays and null compose', () => {
    const items = ['<b>', 'Tana & Isalo']
    expect(String(html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>${null}${false}<a title="${'"x"'}">`)).toBe(
      '<ul><li>&lt;b&gt;</li><li>Tana &amp; Isalo</li></ul><a title="&quot;x&quot;">',
    )
  })
})

describe('HTML: CSS inlining and the text part', () => {
  test('rules by specificity then order; own style wins; @media and :hover kept', async () => {
    const html = await inlineCss(
      '<html><head><style>p{color:red} .lead{color:blue} #x{color:green} a:hover{color:pink} @media (max-width:600px){p{font-size:12px}}</style></head><body><p class="lead" style="margin:0">A</p><p id="x" class="lead">B</p></body></html>',
    )
    expect(html).toContain('<p class="lead" style="color:red; color:blue; margin:0">')
    expect(html).toContain('style="color:red; color:blue; color:green"')
    expect(html).toContain('<style>@media (max-width:600px){p{font-size:12px}}\na:hover{color:pink}</style></head>')
  })

  test('text: hidden preheader dropped; a block after a link starts a new line', () => {
    expect(
      htmlToText(
        '<span style="display: none">Preview</span><div><h1>Hi</h1><a href="https://x.test">Open</a><p>Footer</p></div>',
      ),
    ).toBe('Hi\n\nOpen (https://x.test)\n\nFooter')
  })

  test('text: blocks on lines, links with their URL, entities decoded', () => {
    expect(
      htmlToText('<h1>Hi &amp; bye</h1><p>Go <a href="https://x.test">there</a></p><ul><li>a</li><li>b</li></ul>'),
    ).toBe('Hi & bye\n\nGo there (https://x.test)\n\n- a\n- b')
  })
})

describe('MIME', () => {
  test('alternative text + html, mixed with attachments, encoded non-ASCII headers', () => {
    const mime = toMime(
      {
        from: { address: 'hello@starter.test', name: 'Starter Kit' },
        to: [{ address: 'giulia@example.it', name: 'Giulia Bianchi' }],
        cc: [],
        bcc: [{ address: 'audit@starter.test' }],
        subject: 'Réservation confirmée',
        html: '<p>Hi</p>',
        text: 'Hi',
        attachments: [{ name: 'a.csv', content: 'a,b', type: 'text/csv' }],
        tags: [],
        headers: { 'X-Booking': 'b1' },
      },
      { messageId: 'abc@starter.test', date: new Date('2027-05-14T08:00:00Z') },
    )
    expect(mime).toContain('From: "Starter Kit" <hello@starter.test>')
    expect(mime).toContain('Subject: =?UTF-8?B?')
    expect(mime).not.toContain('audit@starter.test') // bcc is in the envelope only
    expect(mime).toContain('multipart/mixed')
    expect(mime).toContain('multipart/alternative')
    expect(mime).toContain('Content-Disposition: attachment; filename="a.csv"')
    expect(mime).toContain(Buffer.from('<p>Hi</p>').toString('base64'))
  })
})

describe('defineMail and Mailer', () => {
  test("rendered in the recipient's locale: subject translated, CSS inlined, text derived, tagged with the name", async () => {
    const m = await mailer().render(welcome, { name: '<Ada>' }, { to: 'ada@example.test', locale: 'fr' })
    expect(m.subject).toBe('Bienvenue <Ada>')
    expect(m.html).toContain('<p class="lead" style="color:#0f766e">Votre compte est prêt.</p>')
    expect(m.html).toContain('<p>&lt;Ada&gt;</p>')
    expect(m.text).toBe('Votre compte est prêt.\n\n<Ada>')
    expect(m.from).toEqual({ address: 'hello@starter.test', name: 'Starter' })
    expect(m.tags).toEqual(['users.welcome'])
  })

  test('send() delivers through the transport; errors name what is missing', async () => {
    transport.messages.length = 0
    await mailer().send(
      welcome,
      { name: 'Ada' },
      { to: [{ email: 'ada@example.test', name: 'Ada' }], bcc: 'audit@x.test' },
    )
    expect(transport.messages.map((m) => [m.to[0]?.address, m.bcc[0]?.address])).toEqual([
      ['ada@example.test', 'audit@x.test'],
    ])
    await expect(mailer().send(welcome, { name: 'A' }, { to: [] })).rejects.toThrow(/no recipient/)
    await expect(mailer().send(welcome, { name: 'A' }, { to: 'not-an-address' })).rejects.toThrow(
      /not an email address/,
    )
    await expect(new Mailer(app, {}, transport).send(welcome, { name: 'A' }, { to: 'a@x.test' })).rejects.toThrow(
      /mail.from/,
    )
  })

  test("addresses: 'Name <a@b.c>' as MAIL_FROM writes it, plain, or objects", () => {
    expect(address('Acme Shop <hello@acme.test>')).toEqual({ address: 'hello@acme.test', name: 'Acme Shop' })
    expect(address('"Acme, Inc." <hello@acme.test>')).toEqual({ address: 'hello@acme.test', name: 'Acme, Inc.' })
    expect(address('<hello@acme.test>')).toEqual({ address: 'hello@acme.test' })
    expect(address(' hello@acme.test ')).toEqual({ address: 'hello@acme.test' })
    expect(() => address('Acme <not an address>')).toThrow(/not an email address/)
  })

  test('queue() without @tsootr/queue: sent after the current task, not before', async () => {
    transport.messages.length = 0
    await mailer().queue(welcome, { name: 'Ada' }, { to: 'ada@example.test' })
    expect(transport.messages).toHaveLength(0)
    await Bun.sleep(5)
    expect(transport.messages).toHaveLength(1)
  })

  test('MailFake renders and records; assertions say what was sent', async () => {
    const fake = new MailFake(app, { from: 'hello@starter.test' })
    await fake.send(welcome, { name: 'Ada' }, { to: 'ada@example.test' })
    await fake.queue(welcome, { name: 'Bo' }, { to: 'bo@example.test', locale: 'fr' })
    fake.assertSent(welcome, (m) => m.to[0]?.address === 'bo@example.test' && m.subject === 'Bienvenue Bo')
    expect(fake.sent.map((s) => s.queued)).toEqual([false, true])
    fake.assertQueued(welcome, (m) => m.to[0]?.address === 'bo@example.test')
    expect(() => fake.assertQueued(welcome, (m) => m.to[0]?.address === 'ada@example.test')).toThrow(
      'Expected mail users.welcome to be queued matching the predicate',
    )
    expect(() => fake.assertSent('users.goodbye')).toThrow('Expected mail users.goodbye to be sent')
    expect(() => fake.assertNothingSent()).toThrow(/users.welcome/)
  })
})

describe('make:mail', () => {
  const root = mkdtempSync(join(tmpdir(), 'tsootr-mail-'))
  mkdirSync(join(root, 'modules/invoices'), { recursive: true })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('writes modules/<m>/mail/<name>.ts with a translated subject and a preview', () => {
    const io = new (class extends ConsoleIO {
      override write() {}
      override error() {}
    })()
    const a = new Application({ root }).instance(ConsoleIO, io)
    const code = runInContext({ app: a, scope: a.createScope() }, () =>
      new MakeMailCommand().handle({ module: 'invoices', name: 'InvoiceReminder', force: false } as never),
    )
    expect(code).toBe(0)
    const file = readFileSync(join(root, 'modules/invoices/mail/invoice-reminder.ts'), 'utf8')
    expect(file).toContain("name: 'invoices.invoice_reminder'")
    expect(file).toContain('export const invoiceReminderMail = defineMail({')
  })
})

/** A tiny SMTP server: records commands and the DATA it receives. */
function smtpServer(options: { auth?: 'PLAIN' | 'LOGIN' } = {}) {
  const commands: string[] = []
  let data = ''
  const server = Bun.listen<{ inData: boolean; buf: string }>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(s) {
        s.data = { inData: false, buf: '' }
        s.write('220 test ESMTP\r\n')
      },
      data(s, chunk) {
        s.data.buf += chunk.toString()
        let i = s.data.buf.indexOf('\r\n')
        while (i >= 0) {
          const line = s.data.buf.slice(0, i)
          s.data.buf = s.data.buf.slice(i + 2)
          if (s.data.inData) {
            if (line === '.') {
              s.data.inData = false
              s.write('250 OK queued as 42\r\n')
            } else data += `${line}\n`
          } else {
            commands.push(line)
            const verb = line.split(' ')[0]?.toUpperCase()
            if (verb === 'EHLO')
              s.write(`250-test\r\n${options.auth ? `250-AUTH ${options.auth}\r\n` : ''}250 SIZE 1000000\r\n`)
            else if (verb === 'AUTH' && line.includes('PLAIN')) s.write('235 ok\r\n')
            else if (verb === 'AUTH') s.write('334 VXNlcm5hbWU6\r\n')
            else if (commands.at(-2)?.startsWith('AUTH LOGIN')) s.write('334 UGFzc3dvcmQ6\r\n')
            else if (commands.at(-3)?.startsWith('AUTH LOGIN')) s.write('235 ok\r\n')
            else if (verb === 'DATA') {
              s.data.inData = true
              s.write('354 go\r\n')
            } else if (verb === 'QUIT') s.write('221 bye\r\n')
            else s.write('250 ok\r\n')
          }
          i = s.data.buf.indexOf('\r\n')
        }
      },
    },
  })
  return { port: server.port, commands, data: () => data, stop: () => server.stop(true) }
}

describe('SMTP client', () => {
  test('EHLO, AUTH PLAIN, MAIL, RCPT (to, cc, bcc), dot-stuffed DATA, QUIT', async () => {
    const srv = smtpServer({ auth: 'PLAIN' })
    try {
      const reply = await sendSmtp(
        { host: '127.0.0.1', port: srv.port, user: 'u', password: 'p' },
        { from: 'a@x.test', to: ['b@x.test', 'c@x.test'] },
        'Subject: hi\r\n\r\n.leading dot\r\nend\r\n',
      )
      expect(reply).toContain('250 OK queued as 42')
      expect(srv.commands).toEqual([
        'EHLO localhost',
        `AUTH PLAIN ${Buffer.from('\0u\0p').toString('base64')}`,
        'MAIL FROM:<a@x.test>',
        'RCPT TO:<b@x.test>',
        'RCPT TO:<c@x.test>',
        'DATA',
        'QUIT',
      ])
      expect(srv.data()).toBe('Subject: hi\n\n..leading dot\nend\n')
    } finally {
      srv.stop()
    }
  })

  test('AUTH LOGIN when PLAIN is not offered; a refused plain connection; a rejected command', async () => {
    const srv = smtpServer({ auth: 'LOGIN' })
    try {
      await sendSmtp(
        { host: '127.0.0.1', port: srv.port, user: 'u', password: 'p' },
        { from: 'a@x.test', to: ['b@x.test'] },
        'x\r\n',
      )
      expect(srv.commands.slice(1, 4)).toEqual([
        'AUTH LOGIN',
        Buffer.from('u').toString('base64'),
        Buffer.from('p').toString('base64'),
      ])
      await expect(
        sendSmtp(
          { host: '127.0.0.1', port: srv.port, allowPlain: false },
          { from: 'a@x.test', to: ['b@x.test'] },
          'x\r\n',
        ),
      ).rejects.toThrow(/does not offer STARTTLS/)
    } finally {
      srv.stop()
    }
  })
})

describe('HTTP API transports', () => {
  test('Resend, Postmark and Brevo get their own request shape', async () => {
    const calls: { path: string; headers: Headers; body: Record<string, unknown> }[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        calls.push({
          path: new URL(req.url).pathname,
          headers: req.headers,
          body: (await req.json()) as Record<string, unknown>,
        })
        return Response.json({ id: 'r1', MessageID: 'p1', messageId: 'b1' })
      },
    })
    const endpoint = `http://localhost:${server.port}`
    const message = await mailer().render(welcome, { name: 'Ada' }, { to: { email: 'ada@example.test', name: 'Ada' } })
    try {
      expect((await new ResendTransport({ apiKey: 'k', endpoint }).send(message)).id).toBe('r1')
      expect((await new PostmarkTransport({ apiKey: 'k', endpoint }).send(message)).id).toBe('p1')
      expect((await new BrevoTransport({ apiKey: 'k', endpoint }).send(message)).id).toBe('b1')
      expect(calls.map((c) => c.path)).toEqual(['/emails', '/email', '/v3/smtp/email'])
      expect(calls[0]?.headers.get('authorization')).toBe('Bearer k')
      expect(calls[0]?.body).toMatchObject({
        to: ['Ada <ada@example.test>'],
        subject: 'Welcome Ada',
        tags: [{ name: 'tag', value: 'users_welcome' }], // Resend accepts no dot in a tag
      })
      expect(calls[1]?.headers.get('x-postmark-server-token')).toBe('k')
      expect(calls[1]?.body).toMatchObject({ To: 'Ada <ada@example.test>', Tag: 'users.welcome' })
      expect(calls[2]?.body).toMatchObject({
        sender: { email: 'hello@starter.test' },
        to: [{ email: 'ada@example.test', name: 'Ada' }],
      })
      expect((calls[2]?.body.attachment as { content: string }[] | undefined)?.[0]?.content).toBe(
        Buffer.from('a,b\n1,2\n').toString('base64'),
      )
    } finally {
      server.stop(true)
    }
  })
})
