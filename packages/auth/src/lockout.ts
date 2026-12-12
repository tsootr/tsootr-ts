import { AppError, type Cache, type Clock, type Duration, Event, type EventBus } from '@tsootr/core'
import { DEFAULT_KIND } from './config'

/** An account was locked after too many failed passwords. Listen to it to tell the user. */
export class AccountLocked extends Event<{
  /** The kind of user (`user` in an app with one kind). */
  kind: string
  email: string
  userId?: string
  ip: string | undefined
  until: Date
}>('auth.account_locked') {}

/** 423: the account is locked until `until` (`retryAfter` in seconds). */
export class AccountLockedError extends AppError {
  constructor(
    readonly until: Date,
    now: Date = new Date(),
  ) {
    super('auth.account_locked', 'This account is locked after too many failed attempts. Try again later.', {
      status: 423,
      params: { retryAfter: Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000)) },
    })
  }
}

export type LockoutOptions = {
  /** Failed passwords before the account locks (default 5). */
  attempts?: number
  /** How long failures are counted, and how long the lock lasts (default `'15m'`). */
  decay?: Duration
}

const normal = (email: string) => email.trim().toLowerCase()

/**
 * Account lockout, per kind of user and email (not per IP: it stops a slow guess spread over many addresses). An
 * unknown email locks the same way, so a lock tells nothing about which accounts exist. Failures are counted in the
 * `Cache` (shared between processes with @tsootr/cache). With `auth.lockout` set, `ctx.auth.attempt()` uses it:
 * a locked account is refused (423) before its password is checked.
 */
export class Lockout {
  constructor(
    private readonly cache: () => Cache,
    private readonly clock: () => Clock,
    private readonly events: () => EventBus,
    readonly options: LockoutOptions = {},
  ) {}

  private get decay(): Duration {
    return this.options.decay ?? '15m'
  }

  private key = (what: 'locked' | 'failures', email: string, kind: string) =>
    `security:${what}:${kind}:${normal(email)}`

  /** When the account's lock ends, or undefined if it is not locked. */
  async lockedUntil(email: string, kind = DEFAULT_KIND): Promise<Date | undefined> {
    const stored = await this.cache().get<string>(this.key('locked', email, kind))
    // the end is checked against the Clock too: a cache may keep an entry past its TTL (rounding, a frozen clock)
    const until = stored ? new Date(stored) : undefined
    return until && until > this.clock().now() ? until : undefined
  }

  /** Throw `AccountLockedError` if the account is locked. */
  async assertUnlocked(email: string, kind = DEFAULT_KIND): Promise<void> {
    const until = await this.lockedUntil(email, kind)
    if (until) throw new AccountLockedError(until, this.clock().now())
  }

  /** Count a failed password; locks the account (and emits `AccountLocked`) at the limit. True when it locked. */
  async failed(email: string, info: { kind?: string; userId?: string; ip?: string } = {}): Promise<boolean> {
    const kind = info.kind ?? DEFAULT_KIND
    const cache = this.cache()
    const count = await cache.increment(this.key('failures', email, kind), 1, this.decay)
    if (count < (this.options.attempts ?? 5) || (await this.lockedUntil(email, kind))) return false
    const until = this.clock().add(this.decay)
    await cache.set(this.key('locked', email, kind), until.toISOString(), this.decay)
    await cache.forget(this.key('failures', email, kind))
    await this.events().emit(AccountLocked, {
      kind,
      email: normal(email),
      ...(info.userId ? { userId: info.userId } : {}),
      ip: info.ip,
      until,
    })
    return true
  }

  /** Forget the failures (after a successful login). */
  async succeeded(email: string, kind = DEFAULT_KIND): Promise<void> {
    await this.cache().forget(this.key('failures', email, kind))
  }

  /** Unlock an account now (support, an admin screen). */
  async unlock(email: string, kind = DEFAULT_KIND): Promise<void> {
    await this.cache().forget(this.key('locked', email, kind))
    await this.cache().forget(this.key('failures', email, kind))
  }
}
