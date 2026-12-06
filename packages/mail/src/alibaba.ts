import { createHmac, randomUUID } from 'node:crypto'
import { TsootrError } from '@tsootr/core'
import type { Message } from './message'
import type { Transport } from './transports'

/** `config/mail.ts` → `transports.alibaba`. */
export type AlibabaConfig = {
  accessKeyId: string
  accessKeySecret: string
  /** The DirectMail region where the sender address was set up (default `cn-hangzhou`). */
  region?: 'cn-hangzhou' | 'ap-southeast-1' | 'us-east-1' | 'eu-central-1' | (string & {})
  /** Another base URL (tests, a VPC endpoint such as `https://dm-vpc.ap-southeast-1.aliyuncs.com`). */
  endpoint?: string
}

/** RFC 3986 percent-encoding, as Alibaba's signature wants it (`*` → `%2A`, `~` kept, space → `%20`). */
export const percentEncode = (value: string): string =>
  encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** The signature of an Alibaba Cloud RPC request (HMAC-SHA1, signature version 1.0). */
export function alibabaSignature(params: Record<string, string>, secret: string, method = 'POST'): string {
  const query = Object.keys(params)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(params[k] as string)}`)
    .join('&')
  return createHmac('sha1', `${secret}&`)
    .update(`${method}&${percentEncode('/')}&${percentEncode(query)}`)
    .digest('base64')
}

const SMTP_HINT = "use DirectMail's SMTP service instead (driver smtp, host smtpdm…, see the mail docs)"

/**
 * Alibaba Cloud DirectMail, through its `SingleSendMail` API. The API has no Cc, at most 2 Bcc, no attachments
 * and no custom headers: such a message is refused (`mail.unsupported`), never sent in part.
 */
export class AlibabaTransport implements Transport {
  private readonly url: string

  constructor(private readonly config: AlibabaConfig) {
    if (!config.accessKeyId || !config.accessKeySecret)
      throw new TsootrError('mail.config', 'The alibaba mail transport needs accessKeyId and accessKeySecret')
    const region = config.region ?? 'cn-hangzhou'
    this.url = config.endpoint ?? `https://${region === 'cn-hangzhou' ? 'dm' : `dm.${region}`}.aliyuncs.com/`
  }

  async send(m: Message) {
    const refused = [
      m.cc.length ? 'Cc' : undefined,
      m.attachments.length ? 'attachments' : undefined,
      Object.keys(m.headers).length ? 'custom headers' : undefined,
      m.bcc.length > 2 ? 'more than 2 Bcc' : undefined,
      m.to.length > 100 ? 'more than 100 recipients' : undefined,
    ].filter(Boolean)
    if (refused.length)
      throw new TsootrError('mail.unsupported', `DirectMail's API cannot send ${refused.join(', ')}: ${SMTP_HINT}`)

    const params: Record<string, string> = {
      Action: 'SingleSendMail',
      Version: '2015-11-23',
      Format: 'JSON',
      AccessKeyId: this.config.accessKeyId,
      RegionId: this.config.region ?? 'cn-hangzhou',
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      Timestamp: `${new Date().toISOString().slice(0, 19)}Z`,
      AccountName: m.from.address,
      AddressType: '1',
      // `true` would use the reply-to address set in the console; ours comes with the message
      ReplyToAddress: 'false',
      ToAddress: m.to.map((a) => a.address).join(','),
      Subject: m.subject,
    }
    if (m.html) params.HtmlBody = m.html
    if (m.text) params.TextBody = m.text
    if (m.from.name) params.FromAlias = m.from.name.slice(0, 15)
    if (m.replyTo) {
      params.ReplyAddress = m.replyTo.address
      if (m.replyTo.name) params.ReplyAddressAlias = m.replyTo.name
    }
    if (m.bcc.length) params.BccAddress = m.bcc.map((a) => a.address).join(',')
    // DirectMail tags: letters, digits, `_` and `-` only
    const tag = m.tags[0]?.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128)
    if (tag) params.TagName = tag
    params.Signature = alibabaSignature(params, this.config.accessKeySecret)

    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params),
    })
    const text = await res.text()
    const reply = (() => {
      try {
        return JSON.parse(text) as { EnvId?: string; Code?: string; Message?: string }
      } catch {
        return {}
      }
    })()
    // the status and Alibaba's code only: the request holds the key id and the signature
    if (!res.ok)
      throw new TsootrError(
        'mail.transport',
        `DirectMail answered ${res.status}: ${reply.Code ?? ''} ${reply.Message ?? text.slice(0, 200)}`.trim(),
      )
    return { id: String(reply.EnvId ?? '') }
  }
}
