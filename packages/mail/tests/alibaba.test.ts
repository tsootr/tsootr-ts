import { afterAll, describe, expect, test } from 'bun:test'
import { Logger, TsootrError } from '@tsootr/core'
import { AlibabaTransport, alibabaSignature, createTransport, type Message, percentEncode } from '../src'

const message = (over: Partial<Message> = {}): Message => ({
  from: { address: 'noreply@mail.acme.test', name: 'Acme Customer Care' },
  to: [{ address: 'ada@example.test', name: 'Ada' }],
  cc: [],
  bcc: [],
  subject: 'Your invoice',
  html: '<p>Hello</p>',
  text: 'Hello',
  attachments: [],
  tags: ['invoices.sent'],
  headers: {},
  ...over,
})

/** A stand-in DirectMail endpoint: records each form, answers with `reply`. */
const received: Record<string, string>[] = []
let reply = { status: 200, body: { EnvId: '600000000000642', RequestId: 'r-1' } as Record<string, unknown> }
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    received.push(Object.fromEntries(new URLSearchParams(await req.text())))
    return Response.json(reply.body, { status: reply.status })
  },
})
afterAll(() => server.stop(true))
const endpoint = `http://localhost:${server.port}/`
const transport = () => new AlibabaTransport({ accessKeyId: 'LTAIkeyid', accessKeySecret: 's3cret', endpoint })

describe('Alibaba Cloud DirectMail', () => {
  test("the signature matches Alibaba's published example", () => {
    const params = {
      AccessKeyId: 'testid',
      AccountName: "<a%b'>",
      Action: 'SingleSendMail',
      AddressType: '1',
      Format: 'XML',
      HtmlBody: '4',
      RegionId: 'cn-hangzhou',
      ReplyToAddress: 'true',
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: 'c1b2c332-4cfb-4a0f-b8cc-ebe622aa0a5c',
      SignatureVersion: '1.0',
      Subject: '3',
      TagName: '2',
      Timestamp: '2016-10-20T06:27:56Z',
      ToAddress: '1@test.com',
      Version: '2015-11-23',
    }
    expect(alibabaSignature(params, 'testsecret')).toBe('llJfXJjBW3OacrVgxxsITgYaYm0=')
    expect(percentEncode("a b*c~d'é")).toBe('a%20b%2Ac~d%27%C3%A9')
  })

  test('SingleSendMail: a signed form with the message; the EnvId is the id', async () => {
    const sent = await transport().send(
      message({
        to: [{ address: 'ada@example.test', name: 'Ada' }, { address: 'bob@example.test' }],
        bcc: [{ address: 'archive@acme.test' }],
        replyTo: { address: 'support@acme.test', name: 'Support' },
      }),
    )
    expect(sent.id).toBe('600000000000642')
    const form = received.at(-1) as Record<string, string>
    expect(form).toMatchObject({
      Action: 'SingleSendMail',
      Version: '2015-11-23',
      Format: 'JSON',
      AccessKeyId: 'LTAIkeyid',
      RegionId: 'cn-hangzhou',
      AccountName: 'noreply@mail.acme.test',
      AddressType: '1',
      FromAlias: 'Acme Customer C', // cut to 15 characters
      ReplyToAddress: 'false',
      ReplyAddress: 'support@acme.test',
      ReplyAddressAlias: 'Support',
      ToAddress: 'ada@example.test,bob@example.test',
      BccAddress: 'archive@acme.test',
      Subject: 'Your invoice',
      HtmlBody: '<p>Hello</p>',
      TextBody: 'Hello',
      TagName: 'invoices_sent',
    })
    expect(form.Timestamp).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    const { Signature, ...signed } = form
    expect(Signature).toBe(alibabaSignature(signed, 's3cret'))
  })

  test('what the API cannot send is refused before any request, pointing to SMTP', async () => {
    const before = received.length
    for (const [over, what] of [
      [{ cc: [{ address: 'cc@example.test' }] }, 'Cc'],
      [{ attachments: [{ name: 'a.pdf', content: 'x' }] }, 'attachments'],
      [{ headers: { 'List-Unsubscribe': '<mailto:u@acme.test>' } }, 'custom headers'],
      [{ bcc: ['a', 'b', 'c'].map((n) => ({ address: `${n}@example.test` })) }, 'more than 2 Bcc'],
    ] as const) {
      const error = await transport()
        .send(message(over as Partial<Message>))
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(TsootrError)
      expect((error as TsootrError).code).toBe('mail.unsupported')
      expect((error as Error).message).toContain(what)
      expect((error as Error).message).toContain('SMTP')
    }
    expect(received.length).toBe(before)
  })

  test("a refusal names Alibaba's code, never the credentials", async () => {
    reply = { status: 400, body: { Code: 'InvalidMailAddress.NotFound', Message: 'The mail address is not found.' } }
    const error = (await transport()
      .send(message())
      .catch((e: unknown) => e)) as TsootrError
    expect(error.code).toBe('mail.transport')
    expect(error.message).toBe('DirectMail answered 400: InvalidMailAddress.NotFound The mail address is not found.')
    expect(error.message).not.toContain('LTAIkeyid')
  })

  test('the region picks the endpoint; credentials are required; createTransport knows the driver', () => {
    const urlOf = (t: AlibabaTransport) => (t as unknown as { url: string }).url
    expect(urlOf(new AlibabaTransport({ accessKeyId: 'k', accessKeySecret: 's' }))).toBe('https://dm.aliyuncs.com/')
    expect(urlOf(new AlibabaTransport({ accessKeyId: 'k', accessKeySecret: 's', region: 'ap-southeast-1' }))).toBe(
      'https://dm.ap-southeast-1.aliyuncs.com/',
    )
    expect(() => new AlibabaTransport({ accessKeyId: '', accessKeySecret: 's' })).toThrow(/accessKeyId/)
    expect(createTransport('alibaba', { accessKeyId: 'k', accessKeySecret: 's' }, Logger.null())).toBeInstanceOf(
      AlibabaTransport,
    )
  })
})
