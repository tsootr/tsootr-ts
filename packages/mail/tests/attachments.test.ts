import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, Logger, Translator, type TsootrError } from '@tsootr/core'
import {
  ArrayTransport,
  BrevoTransport,
  defineMail,
  diskAttachment,
  fileAttachment,
  html,
  Mailer,
  type Message,
  PostmarkTransport,
  ResendTransport,
  toMime,
} from '../src'

const app = new Application()
  .instance(Translator, new Translator({ locales: ['en'], default: 'en' }, {}))
  .singleton(Logger, () => Logger.null())
const transport = new ArrayTransport()
const mailer = new Mailer(app, { from: 'Acme <hello@acme.test>' }, transport)
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

const invoiceMail = defineMail({
  name: 'invoices.sent',
  build: (_ctx, { ref }: { ref: string }) => ({
    subject: `Invoice ${ref}`,
    html: html`<img src="cid:logo" alt="Acme"><p>Invoice ${ref}</p>`,
    attachments: [{ name: 'logo.png', content: png, cid: 'logo' }],
  }),
})

const dir = mkdtempSync(join(tmpdir(), 'tsootr-attach-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const errorOf = (p: Promise<unknown>) => p.then(() => undefined).catch((e: unknown) => e as TsootrError)

describe('inline images (cid)', () => {
  test('MIME: the HTML and its images in multipart/related, other files in multipart/mixed', async () => {
    const message = await mailer.render(
      invoiceMail,
      { ref: '0042' },
      {
        to: 'ada@example.test',
        attachments: [{ name: 'invoice-0042.pdf', content: '%PDF' }],
      },
    )
    expect(message.attachments.map((a) => [a.name, a.type, a.cid])).toEqual([
      ['logo.png', 'image/png', 'logo'],
      ['invoice-0042.pdf', 'application/pdf', undefined], // per send, after build()'s; type from the name
    ])
    const mime = toMime(message, { messageId: 'm1@acme.test' })
    const at = (s: string) => mime.indexOf(s)
    expect(at('multipart/mixed')).toBeGreaterThan(-1)
    expect(at('multipart/related')).toBeGreaterThan(at('multipart/mixed'))
    expect(at('multipart/alternative')).toBeGreaterThan(at('multipart/related'))
    expect(mime).toContain('Content-Type: image/png; name="logo.png"')
    expect(mime).toContain('Content-ID: <logo>\r\nContent-Disposition: inline; filename="logo.png"')
    expect(mime).toContain('Content-Disposition: attachment; filename="invoice-0042.pdf"')

    const only = toMime(await mailer.render(invoiceMail, { ref: '1' }, { to: 'ada@example.test' }), {
      messageId: 'm2@x',
    })
    expect(only).not.toContain('multipart/mixed')
    expect(only).toContain('multipart/related')
  })

  test('render() catches an image the HTML shows but no attachment holds, and a cid used twice', async () => {
    const broken = defineMail({
      name: 'users.welcome',
      build: () => ({ subject: 'Hi', html: '<img src="cid:banner">' }),
    })
    const missing = await errorOf(mailer.render(broken, undefined, { to: 'ada@example.test' }))
    expect(missing?.code).toBe('mail.missing_inline')
    expect(missing?.message).toContain('users.welcome: the HTML shows cid:banner')
    const twice = await errorOf(
      mailer.render(
        invoiceMail,
        { ref: '1' },
        {
          to: 'ada@example.test',
          attachments: [{ name: 'other.png', content: png, cid: 'logo' }],
        },
      ),
    )
    expect(twice?.code).toBe('mail.duplicate_inline')
  })

  test('Resend and Postmark send the content id; Brevo, which cannot, refuses', async () => {
    const bodies: Record<string, unknown>[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push((await req.json()) as Record<string, unknown>)
        return Response.json({ id: 'r', MessageID: 'p' })
      },
    })
    const endpoint = `http://localhost:${server.port}`
    const message: Message = await mailer.render(invoiceMail, { ref: '0042' }, { to: 'ada@example.test' })
    try {
      await new ResendTransport({ apiKey: 'k', endpoint }).send(message)
      await new PostmarkTransport({ apiKey: 'k', endpoint }).send(message)
      expect((bodies[0]?.attachments as unknown[] | undefined)?.[0]).toMatchObject({
        filename: 'logo.png',
        content_id: 'logo',
      })
      expect((bodies[1]?.Attachments as unknown[] | undefined)?.[0]).toMatchObject({
        Name: 'logo.png',
        ContentID: 'cid:logo',
      })
      const refused = await errorOf(new BrevoTransport({ apiKey: 'k', endpoint }).send(message))
      expect(refused?.code).toBe('mail.unsupported')
      expect(bodies).toHaveLength(2)
    } finally {
      server.stop(true)
    }
  })
})

describe('attachments from files and disks', () => {
  test('fileAttachment(): bytes, name and type from the path; options win; a missing file is an error', async () => {
    const path = join(dir, 'report-2026.csv')
    writeFileSync(path, 'a,b\n1,2\n')
    const report = await fileAttachment(path)
    expect([report.name, report.type, new TextDecoder().decode(report.content as Uint8Array)]).toEqual([
      'report-2026.csv',
      'text/csv',
      'a,b\n1,2\n',
    ])
    expect(await fileAttachment(path, { name: 'report.txt', cid: 'r' })).toMatchObject({
      name: 'report.txt',
      type: 'text/plain',
      cid: 'r',
    })
    const missing = await errorOf(fileAttachment(join(dir, 'nope.pdf')))
    expect(missing?.code).toBe('mail.attachment_missing')
  })

  test('diskAttachment(): any disk with get(key), such as a @tsootr/storage disk', async () => {
    const disk = { get: async (key: string) => new TextEncoder().encode(`contents of ${key}`) }
    const file = await diskAttachment(disk, 'invoices/2026/0042.pdf')
    expect([file.name, file.type]).toEqual(['0042.pdf', 'application/pdf'])
    await mailer.send(invoiceMail, { ref: '0042' }, { to: 'ada@example.test', attachments: [file] })
    expect(transport.messages.at(-1)?.attachments.map((a) => a.name)).toEqual(['logo.png', '0042.pdf'])
  })
})
