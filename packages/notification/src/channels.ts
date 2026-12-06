import { type Logger, TsootrError } from '@tsootr/core'
import { E164, type WhatsAppMessage } from './notification'

/** What a channel gets for one delivery: the route (a phone, an address, an id) and the built message. */
export type Outbound = { route: string; message: unknown; type: string; deliveryId: string }

/** Delivers one message. A `manual` channel only records it, for staff to send by hand (status `manual`). */
export interface Channel {
  readonly manual?: boolean
  /** Resolves to the provider's message id, when it gives one. */
  send(outbound: Outbound): Promise<{ id?: string } | undefined>
}

/** A provider refused a message: the status and the start of its answer, never the credentials. */
export class ChannelError extends TsootrError {
  constructor(
    readonly provider: string,
    readonly status: number,
    body: string,
  ) {
    super('notification.provider', `${provider} answered ${status}: ${body.slice(0, 300)}`)
  }
}

async function call(provider: string, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, init)
  const text = await res.text()
  if (!res.ok) throw new ChannelError(provider, res.status, text)
  return text ? (JSON.parse(text) as Record<string, unknown>) : {}
}

const phone = (route: string): string => {
  if (!E164.test(route))
    throw new TsootrError('notification.bad_phone', `"${route}" is not an E.164 phone number (e.g. +254712345678)`)
  return route
}

const text = (message: unknown, channel: string): string => {
  if (typeof message !== 'string' || !message)
    throw new TsootrError('notification.bad_message', `The ${channel} message must be a non-empty string`)
  return message
}

/** Writes each message to the log (development; the default driver of `sms` and `whatsapp`). */
export class LogChannel implements Channel {
  constructor(
    private readonly name: string,
    private readonly log: Logger,
  ) {}
  async send({ route, message, type }: Outbound) {
    this.log.info('notification.logged', { channel: this.name, to: route, type, message })
    return undefined
  }
}

/** Leaves the message for staff to send by hand (status `manual` in `tsootr_notification_deliveries`). */
export class ManualChannel implements Channel {
  readonly manual = true
  async send() {
    return undefined
  }
}

/**
 * SMS through Africa's Talking (Kenya, Nigeria, Uganda, Tanzania, Rwanda, Malawi, …). `username: 'sandbox'` uses
 * the sandbox endpoint. A recipient status outside 100–102 (queued, sent, processed) is an error.
 */
export class AfricasTalkingSms implements Channel {
  constructor(private readonly config: { username: string; apiKey: string; from?: string; endpoint?: string }) {}
  async send({ route, message }: Outbound) {
    const base =
      this.config.endpoint ??
      (this.config.username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com')
    const body = new URLSearchParams({
      username: this.config.username,
      to: phone(route),
      message: text(message, 'sms'),
    })
    if (this.config.from) body.set('from', this.config.from)
    const reply = await call("Africa's Talking", `${base}/version1/messaging`, {
      method: 'POST',
      headers: {
        apiKey: this.config.apiKey,
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
    })
    const [first] =
      (reply.SMSMessageData as { Recipients?: { statusCode: number; status: string; messageId: string }[] })
        ?.Recipients ?? []
    if (!first || first.statusCode < 100 || first.statusCode > 102)
      throw new ChannelError("Africa's Talking", first?.statusCode ?? 0, first?.status ?? JSON.stringify(reply))
    return { id: first.messageId }
  }
}

/** SMS through Twilio (`from` a number, or `messagingServiceSid`). */
export class TwilioSms implements Channel {
  constructor(
    private readonly config: {
      accountSid: string
      authToken: string
      from?: string
      messagingServiceSid?: string
      endpoint?: string
    },
  ) {}
  async send({ route, message }: Outbound) {
    const body = new URLSearchParams({ To: phone(route), Body: text(message, 'sms') })
    if (this.config.messagingServiceSid) body.set('MessagingServiceSid', this.config.messagingServiceSid)
    else if (this.config.from) body.set('From', this.config.from)
    else throw new TsootrError('notification.no_sender', 'Twilio needs `from` or `messagingServiceSid`')
    const base = this.config.endpoint ?? 'https://api.twilio.com'
    const reply = await call('Twilio', `${base}/2010-04-01/Accounts/${this.config.accountSid}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${btoa(`${this.config.accountSid}:${this.config.authToken}`)}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
    })
    return { id: String(reply.sid ?? '') }
  }
}

/**
 * WhatsApp through Meta's Cloud API. Free text reaches a user only within 24 h of their last message; outside that
 * window, send an approved template (`{ template, language, params }`).
 */
export class WhatsAppCloud implements Channel {
  constructor(
    private readonly config: {
      phoneNumberId: string
      accessToken: string
      apiVersion?: string
      defaultLanguage?: string
      endpoint?: string
    },
  ) {}
  async send({ route, message }: Outbound) {
    const msg = message as WhatsAppMessage
    const content =
      typeof msg === 'string'
        ? { type: 'text', text: { body: text(msg, 'whatsapp') } }
        : {
            type: 'template',
            template: {
              name: msg.template,
              language: { code: msg.language ?? this.config.defaultLanguage ?? 'en' },
              components: msg.params?.length
                ? [{ type: 'body', parameters: msg.params.map((p) => ({ type: 'text', text: p })) }]
                : [],
            },
          }
    const base = this.config.endpoint ?? 'https://graph.facebook.com'
    const url = `${base}/${this.config.apiVersion ?? 'v21.0'}/${this.config.phoneNumberId}/messages`
    const reply = await call('WhatsApp', url, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.config.accessToken}`, 'content-type': 'application/json' },
      // the Cloud API wants the number without its plus
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone(route).slice(1), ...content }),
    })
    return { id: (reply.messages as { id: string }[] | undefined)?.[0]?.id }
  }
}

/** `notification.sms` / `notification.whatsapp` → a channel: `{ driver, ...credentials }`. */
export type ChannelConfig = { driver?: string } & Record<string, unknown>

/** The channel for a config entry. Drivers: `log` (default), `manual`, `africastalking`, `twilio`, `cloud`. */
export function createChannel(name: string, config: ChannelConfig | undefined, log: Logger): Channel {
  const driver = config?.driver ?? 'log'
  switch (driver) {
    case 'log':
      return new LogChannel(name, log)
    case 'manual':
      return new ManualChannel()
    case 'africastalking':
      return new AfricasTalkingSms(config as never)
    case 'twilio':
      return new TwilioSms(config as never)
    case 'cloud':
      return new WhatsAppCloud(config as never)
    default:
      throw new TsootrError(
        'notification.unknown_driver',
        `Unknown ${name} driver "${driver}" (log, manual, africastalking, twilio, cloud)`,
      )
  }
}
