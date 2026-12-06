import {
  type Clock,
  type Duration,
  type Encrypter,
  type EventBus,
  type Logger,
  parseDuration,
  type RateLimit,
  type RateLimiter,
  TsootrError,
} from '@tsootr/core'
import { type Database, sql } from '@tsootr/database'
import { OtpSent } from './events'

/** `config/auth.ts` → `otp`. */
export type OtpConfig = {
  /** Digits in a code. Default 6. */
  length?: number
  /** How long a code is valid. Default `'10m'`. */
  lifetime?: Duration
  /** Wrong guesses before a code is used up. Default 5. */
  maxAttempts?: number
  /** Codes sent to one destination for one purpose. Default `'3/10min'` (SMS costs money; stops SMS pumping). */
  sendThrottle?: RateLimit
  /** The default channel. Default `'sms'`. */
  channel?: 'sms' | 'whatsapp'
}

/** What a sender gets: where, the code, and enough to word the message. */
export type OtpMessage = {
  destination: string
  code: string
  purpose: string
  channel: 'sms' | 'whatsapp'
  locale?: string
  expiresInMinutes: number
}

/** Delivers a code: `NotificationProvider` gives one (SMS / WhatsApp); `otp.useSender(fn)` replaces it. */
export type OtpSender = (message: OtpMessage) => Promise<void>

const E164 = /^\+[1-9]\d{6,14}$/

/** Uniform random digits (rejection sampling: no modulo bias). */
function digits(length: number): string {
  let out = ''
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < 250 && out.length < length) out += String(byte % 10)
    }
  }
  return out
}

/**
 * One-time codes for phone sign-in and verification, the usual way people log in where email is rare.
 * - Codes are stored only as an HMAC under the app key (`tsootr_otp_codes`), so a leaked table reveals nothing.
 * - A new code replaces the older ones.
 * - A code is accepted once, until it expires, and is used up after `maxAttempts` wrong guesses.
 * - Sending is rate-limited per destination.
 *
 * ```ts
 * await ctx.get(Otp).send('+254712345678', { locale: ctx.locale })        // POST /login/phone
 * const user = await ctx.auth.attemptOtp('+254712345678', input.code)     // POST /login/phone/verify
 * ```
 */
export class Otp {
  private sender?: OtpSender

  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
    private readonly encrypter: Encrypter,
    private readonly limiter: RateLimiter,
    private readonly events: EventBus,
    private readonly log: Logger,
    private readonly config: OtpConfig & { production: boolean },
  ) {}

  /** Deliver codes with this function (a custom gateway, or a test). */
  useSender(sender: OtpSender): this {
    this.sender = sender
    return this
  }

  /** Make a code for `destination` (an E.164 phone) and send it. 429 when too many were sent. */
  async send(
    destination: string,
    options: { purpose?: string; channel?: 'sms' | 'whatsapp'; locale?: string } = {},
  ): Promise<{ expiresAt: Date }> {
    if (!E164.test(destination))
      throw new TsootrError('auth.bad_phone', `"${destination}" is not an E.164 phone number (+254712345678)`)
    const purpose = options.purpose ?? 'login'
    const channel = options.channel ?? this.config.channel ?? 'sms'
    await this.limiter.enforce(`otp:send:${purpose}:${destination}`, this.config.sendThrottle ?? '3/10min')
    const code = digits(this.config.length ?? 6)
    const lifetimeMs = parseDuration(this.config.lifetime ?? '10m')
    const now = this.clock.now()
    const expiresAt = new Date(now.getTime() + lifetimeMs)
    // outside the caller's transaction: a code that was sent must exist even if the request rolls back
    await this.db.withoutTransaction(() =>
      this.db.transaction(async () => {
        await this.db.exec(sql`
          update tsootr_otp_codes set consumed_at = ${now}
          where destination = ${destination} and purpose = ${purpose} and consumed_at is null`)
        await this.db.exec(sql`
          insert into tsootr_otp_codes (id, purpose, destination, code_hash, expires_at)
          values (${Bun.randomUUIDv7()}, ${purpose}, ${destination},
                  ${this.encrypter.sign(this.material(purpose, destination, code))}, ${expiresAt})`)
      }),
    )
    const message: OtpMessage = {
      destination,
      code,
      purpose,
      channel,
      locale: options.locale,
      expiresInMinutes: Math.ceil(lifetimeMs / 60_000),
    }
    if (this.sender) await this.sender(message)
    else if (this.config.production)
      throw new TsootrError(
        'auth.no_otp_sender',
        'No way to send one-time codes: list NotificationProvider (sms / whatsapp), or call otp.useSender()',
      )
    // development without a channel: the code in the log, so the flow can be tried
    else this.log.warn('auth.otp_code', { destination, purpose, code })
    await this.events.emit(OtpSent, { destination, purpose, channel })
    return { expiresAt }
  }

  /**
   * True once for the right code. A wrong code counts an attempt; the code is used up after `maxAttempts`.
   * Recorded outside the caller's transaction, so a rollback cannot give attempts back.
   */
  async verify(destination: string, code: string, purpose = 'login'): Promise<boolean> {
    const given = code.replace(/\s/g, '')
    if (!/^\d{4,10}$/.test(given)) return false
    const max = this.config.maxAttempts ?? 5
    const now = this.clock.now()
    return this.db.withoutTransaction(() =>
      this.db.transaction(async () => {
        const row = await this.db.maybeOne<{ id: string; codeHash: string; attempts: number }>(sql`
          select id, code_hash, attempts from tsootr_otp_codes
          where destination = ${destination} and purpose = ${purpose} and consumed_at is null and expires_at > ${now}
          order by created_at desc limit 1
          for update`)
        if (!row) return false
        if (this.encrypter.verify(this.material(purpose, destination, given), row.codeHash)) {
          await this.db.exec(sql`update tsootr_otp_codes set consumed_at = ${now} where id = ${row.id}`)
          return true
        }
        await this.db.exec(sql`
          update tsootr_otp_codes
          set attempts = attempts + 1, consumed_at = case when attempts + 1 >= ${max} then ${now}::timestamptz end
          where id = ${row.id}`)
        return false
      }),
    )
  }

  /** Delete codes that expired more than a day ago (schedule it daily). */
  prune(): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - 86_400_000)
    return this.db.exec(sql`delete from tsootr_otp_codes where expires_at < ${cutoff}`)
  }

  /** What is signed: the code bound to its purpose and destination, so it cannot be replayed elsewhere. */
  private material(purpose: string, destination: string, code: string): string {
    return `otp:${purpose}:${destination}:${code}`
  }
}
