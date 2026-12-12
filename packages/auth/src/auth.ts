import {
  type AuthUser,
  type AuthUsers,
  Clock,
  EventBus,
  type EventClass,
  ForbiddenError,
  parseDuration,
  RateLimiter,
  type SignedInUser,
  TooManyRequestsError,
  TsootrError,
  UnauthorizedError,
} from '@tsootr/core'
import { currentContext } from '@tsootr/core/internal'
import type { HttpContext } from '@tsootr/http'
import { type AuthConfig, DEFAULT_KIND, field, idOf, type KindConfig, type UserSource, unknownKind } from './config'
import { LoggedOut, LoginAttempting, LoginFailed, LoginSucceeded } from './events'
import type { Hash } from './hash'
import type { Lockout } from './lockout'
import type { Otp } from './otp'
import { type Abilities, type AbilityArgs, checkPolicy, Gate, type PolicyClass } from './policy'
import { type AccessToken, type Tokens, tokenCan } from './tokens'
import type { TwoFactor } from './two-factor'

/** The session key holding the signed-in user's id (for the kind `user`; other kinds: `sessionKey(kind)`). */
export const SESSION_KEY = 'auth.id'
/** The session key of a password login waiting for its second factor: `{ id, until }` (ms). */
export const PENDING_KEY = 'auth.two_factor'

/** The session key holding the id of the signed-in user of a kind: one per kind, so kinds never share a sign-in. */
export const sessionKey = (kind: string): string => (kind === DEFAULT_KIND ? SESSION_KEY : `${SESSION_KEY}:${kind}`)
const pendingKey = (kind: string): string => (kind === DEFAULT_KIND ? PENDING_KEY : `${PENDING_KEY}:${kind}`)

/** A kind name: the keys of `AuthUsers` once the app declares them, else any string. */
export type KindName = keyof AuthUsers extends never ? string : keyof AuthUsers & string
/** The user type of a kind. */
export type UserOf<K> = K extends keyof AuthUsers ? AuthUsers[K] : AuthUser

export type AuthDeps = {
  config: AuthConfig
  /** Every kind of user, with its settings (`kindsOf(config)`). */
  kinds: Record<string, KindConfig>
  users: (kind: string) => Promise<UserSource>
  hash: () => Hash
  tokens: () => Tokens
  twoFactor: () => TwoFactor
  otp: () => Otp
  /** Set when `auth.lockout` is on. */
  lockout?: () => Lockout
}

/**
 * Who is making this request (`ctx.auth`). The `authenticate()` middleware (in the web and api groups) loads the
 * user from the session or a `Bearer` token before the handler runs, so `user()` is synchronous.
 *
 * With several kinds of users, the `users(kind)` middleware of a route group says which kind its requests are for:
 * the session user of that kind, and only tokens of that kind. Without it, only a token signs the request in.
 */
export class Auth {
  private current: SignedInUser | null = null
  /**
   * The kind of user this request is for: chosen by `users(kind)`, the only kind configured, or the kind of the
   * token that signed the request in.
   */
  kind: string | undefined
  /** How the user was authenticated: the session (`web`) or an API token (`token`). */
  guard: 'web' | 'token' | undefined
  /** The API token, when the request used one. */
  token: AccessToken | undefined
  /**
   * True when `completeTwoFactor()` signed the user in with a recovery code, in this request: they have probably lost
   * their phone, so send them to set up two-factor authentication again.
   */
  usedRecoveryCode = false
  loaded = false
  /** True once `users(kind)` chose the kind: tokens of other kinds are then refused. */
  private chosen = false

  constructor(
    private readonly ctx: HttpContext,
    private readonly deps: AuthDeps,
  ) {
    const names = Object.keys(deps.kinds)
    if (names.length === 1) this.kind = names[0]
  }

  /**
   * Make this request about one kind of user (what the `users(kind)` middleware calls): its session user, and a token
   * only if it belongs to that kind.
   */
  async use(kind: string): Promise<void> {
    if (!(kind in this.deps.kinds)) throw unknownKind(kind, Object.keys(this.deps.kinds))
    const same = this.loaded && this.kind === kind // already loaded for this kind (the only one, or the token's)
    this.kind = kind
    this.chosen = true
    if (same) return
    this.set(null)
    await this.load()
  }

  /** The kind a sign-in works on; throws when several kinds are configured and no `users(kind)` chose one. */
  private get loginKind(): string {
    if (this.kind) return this.kind
    throw new TsootrError(
      'auth.kind_required',
      `Several kinds of users are configured: add users('<kind>') to this route's group (${Object.keys(this.deps.kinds).join(', ')})`,
    )
  }

  private users(kind: string): Promise<UserSource> {
    return this.deps.users(kind)
  }

  private emit<P>(event: EventClass<P>, payload: P): Promise<void> {
    return this.ctx.get(EventBus).emit(event, payload)
  }

  private get hasSession(): boolean {
    return this.ctx.session.available
  }

  /** Load the user from a Bearer token, else the session (called by `authenticate()` and `use()`). */
  async load(): Promise<void> {
    this.loaded = true
    const header = this.ctx.request.header('authorization')
    if (header?.startsWith('Bearer ')) {
      const token = await this.deps.tokens().verify(header.slice(7).trim())
      // a token of another kind is a guest here: a customer's token never calls the operators' routes
      if (!token || !(token.userKind in this.deps.kinds) || (this.chosen && token.userKind !== this.kind)) return
      const user = await (await this.users(token.userKind)).find(token.userId)
      if (!user) return
      this.kind = token.userKind
      this.set(user as SignedInUser, 'token', token)
      return
    }
    if (!this.hasSession || !this.kind) return
    const key = sessionKey(this.kind)
    const id = this.ctx.session.get<string>(key)
    if (id === undefined) return
    const user = await (await this.users(this.kind)).find(id)
    if (user) this.set(user as SignedInUser, 'web')
    else this.ctx.session.forget(key) // deleted user
  }

  private set(user: SignedInUser | null, guard?: 'web' | 'token', token?: AccessToken): void {
    this.current = user
    this.guard = user ? guard : undefined
    this.token = token
    const store = currentContext()
    if (store) store.userId = user ? idOf(user) : undefined
    this.ctx.user = user
  }

  /**
   * The signed-in user; throws `UnauthorizedError` (401) for guests. With a kind, the user of that kind, typed from
   * `AuthUsers`: `ctx.auth.user('operator')` is a 401 for anyone but a signed-in operator.
   */
  user(): SignedInUser
  user<K extends KindName>(kind: K): UserOf<K>
  user(kind?: string): SignedInUser {
    if (!this.loaded)
      throw new Error(
        'auth.user() before authentication: add the authenticate() middleware (the web and api groups have it)',
      )
    if (!this.current || (kind !== undefined && kind !== this.kind)) throw new UnauthorizedError()
    return this.current
  }

  /** The user or null. */
  userOrNull(): SignedInUser | null {
    return this.current
  }

  check(): boolean {
    return this.current !== null
  }

  get id(): string | undefined {
    return this.current ? idOf(this.current) : undefined
  }

  /** Sign a user of this request's kind in: new session id (no fixation), new CSRF token. */
  async login(user: SignedInUser): Promise<void> {
    if (!this.hasSession) throw new Error('auth.login() needs the session (web routes)')
    const kind = this.loginKind
    this.ctx.session.regenerate()
    this.ctx.session.forget('_token')
    this.ctx.session.put(sessionKey(kind), idOf(user))
    this.loaded = true
    this.set(user, 'web')
    await this.emit(LoginSucceeded, { kind, userId: idOf(user), ip: this.ip })
  }

  private get ip(): string | undefined {
    return this.ctx.request?.ip()
  }

  /**
   * Sign a user in, unless they turned on two-factor authentication: then the login waits for
   * `completeTwoFactor(code)` (the session remembers who, for `twoFactor.challengeLifetime`). `'two-factor'` tells the
   * handler to ask for the code. Use it after any first factor (password, one-time code).
   */
  async beginLogin(user: SignedInUser): Promise<'logged-in' | 'two-factor'> {
    const kind = this.loginKind
    if (!(await this.deps.twoFactor().for(kind).enabled(user))) {
      await this.login(user)
      return 'logged-in'
    }
    if (!this.hasSession) throw new Error('auth.beginLogin() needs the session (web routes)')
    const lifetime = parseDuration(this.deps.config.twoFactor?.challengeLifetime ?? '10m')
    this.ctx.session.put(pendingKey(kind), {
      id: idOf(user),
      until: this.ctx.get(Clock).now().getTime() + lifetime,
    })
    return 'two-factor'
  }

  /** True while a first-factor login waits for its two-factor code. */
  get twoFactorPending(): boolean {
    return this.pending() !== undefined
  }

  private pending(): string | undefined {
    if (!this.hasSession || !this.kind) return undefined
    const p = this.ctx.session.get<{ id: string; until: number }>(pendingKey(this.kind))
    if (!p) return undefined
    if (p.until < this.ctx.get(Clock).now().getTime()) {
      this.ctx.session.forget(pendingKey(this.kind))
      return undefined
    }
    return p.id
  }

  /**
   * Finish a login that `beginLogin` (or `attempt`) left waiting: a code from the authenticator app or a recovery
   * code. Throttled per user like `attempt` (429). True when the user is now signed in; false for a wrong code or
   * when no login is waiting (or it expired).
   */
  async completeTwoFactor(code: string): Promise<boolean> {
    const id = this.pending()
    if (!id) return false
    const kind = this.loginKind
    const limiter = this.ctx.get(RateLimiter)
    const key = `two-factor:${kind}:${id}`
    const hit = await limiter.hit(key, this.deps.config.throttle ?? '5/min')
    if (!hit.allowed) {
      await this.emit(LoginFailed, { reason: 'throttled', kind, userId: id, ip: this.ip })
      throw new TooManyRequestsError(hit.retryAfter)
    }
    const method = await this.deps.twoFactor().for(kind).check(id, code)
    if (!method) {
      this.ctx.log.warn('auth.two_factor_failed', { kind, userId: id })
      await this.emit(LoginFailed, { reason: 'two_factor', kind, userId: id, ip: this.ip })
      return false
    }
    await limiter.reset(key)
    const user = await (await this.users(kind)).find(id)
    this.ctx.session.forget(pendingKey(kind))
    if (!user) return false
    await this.login(user as SignedInUser)
    this.usedRecoveryCode = method === 'recovery'
    return true
  }

  /**
   * Sign out: the session is emptied and gets a new id. With several kinds of users, only this kind is signed out
   * (the session gets a new id and CSRF token), so a shared session keeps the others.
   */
  async logout(): Promise<void> {
    const user = this.userOrNull()
    const kind = this.kind
    if (this.hasSession) {
      if (Object.keys(this.deps.kinds).length === 1) this.ctx.session.invalidate()
      else if (kind) {
        this.ctx.session.forget(sessionKey(kind))
        this.ctx.session.forget(pendingKey(kind))
        this.ctx.session.regenerate()
        this.ctx.session.forget('_token')
      }
    }
    this.set(null)
    await this.emit(LoggedOut, { kind, userId: user ? idOf(user) : undefined, ip: this.ip })
  }

  /**
   * Check an email and password and sign in. Throttled per email and IP (429 when exceeded); with `auth.lockout`, a
   * locked account is refused (423 `AccountLockedError`) and failures count towards a lock. Constant-time
   * whether or not the email exists, rehashes on login when the hashing parameters changed. Null on failure. A user
   * with two-factor authentication is not signed in yet: `twoFactorPending` is then true (see `beginLogin`).
   */
  async attempt(email: string, password: string): Promise<SignedInUser | null> {
    const { config } = this.deps
    const kind = this.loginKind
    const fields = this.deps.kinds[kind]?.fields
    const hash = this.deps.hash()
    const limiter = this.ctx.get(RateLimiter)
    const key = `login:${kind}:${email.trim().toLowerCase()}|${this.ctx.request.ip() ?? ''}`
    await this.emit(LoginAttempting, { kind, email: email.trim().toLowerCase(), ip: this.ip })
    const lockout = this.deps.lockout?.()
    await lockout?.assertUnlocked(email, kind)
    const hit = await limiter.hit(key, config.throttle ?? '5/min')
    if (!hit.allowed) {
      await this.emit(LoginFailed, { reason: 'throttled', kind, email: email.trim().toLowerCase(), ip: this.ip })
      throw new TooManyRequestsError(hit.retryAfter)
    }
    const emailField = fields?.email ?? 'email'
    const passwordField = fields?.password ?? 'passwordHash'
    const users = await this.users(kind)
    const user = await users.findBy({ [emailField]: email.trim().toLowerCase() })
    const stored = user ? (field(user, passwordField) as string | null) : null
    // verify against a real hash even when there is no user, so timing does not reveal which emails exist
    const ok = await hash.verify(password, stored ?? (await dummyHash(hash)))
    if (!user || !stored || !ok) {
      this.ctx.log.warn('auth.failed', { kind, email })
      await lockout?.failed(email, { kind, ...(user ? { userId: idOf(user) } : {}), ip: this.ip })
      await this.emit(LoginFailed, {
        reason: 'credentials',
        kind,
        email: email.trim().toLowerCase(),
        ...(user ? { userId: idOf(user) } : {}),
        ip: this.ip,
      })
      return null
    }
    await limiter.reset(key)
    await lockout?.succeeded(email, kind)
    if (config.passwords?.rehashOnLogin !== false && hash.needsRehash(stored)) {
      await users.update?.(field(user, 'id'), { [passwordField]: await hash.make(password) })
    }
    await this.beginLogin(user as SignedInUser)
    return user as SignedInUser
  }

  /**
   * Sign in with a phone and the one-time code sent to it (`otp.send(phone)`): throttled per phone and IP (429), then
   * `beginLogin`, so two-factor still applies. Null for a wrong or expired code, or a phone no user has: for sign-up,
   * check the code with `ctx.get(Otp).verify(phone, code)`, create the user, then `login(user)`.
   */
  async attemptOtp(phone: string, code: string): Promise<SignedInUser | null> {
    const { config } = this.deps
    const kind = this.loginKind
    const limiter = this.ctx.get(RateLimiter)
    const key = `login-otp:${kind}:${phone}|${this.ctx.request.ip() ?? ''}`
    await this.emit(LoginAttempting, { kind, phone, ip: this.ip })
    const hit = await limiter.hit(key, config.throttle ?? '5/min')
    if (!hit.allowed) {
      await this.emit(LoginFailed, { reason: 'throttled', kind, phone, ip: this.ip })
      throw new TooManyRequestsError(hit.retryAfter)
    }
    const valid = await this.deps.otp().verify(phone, code, 'login')
    const phoneField = this.deps.kinds[kind]?.fields?.phone ?? 'phone'
    const user = valid ? await (await this.users(kind)).findBy({ [phoneField]: phone }) : null
    if (!user) {
      this.ctx.log.warn('auth.otp_failed', { kind, phone, valid })
      await this.emit(LoginFailed, { reason: 'otp', kind, phone, ip: this.ip })
      return null
    }
    await limiter.reset(key)
    await this.beginLogin(user as SignedInUser)
    return user as SignedInUser
  }

  /** May the user do this? Policies: `can(InvoicePolicy, 'pay', invoice)`; gates: `can('admin.access')`. Guests: false. */
  async can<P extends object, A extends Abilities<P>>(
    policy: PolicyClass<P>,
    ability: A,
    ...args: AbilityArgs<P, A>
  ): Promise<boolean>
  async can(gate: string, ...args: unknown[]): Promise<boolean>
  async can(target: PolicyClass | string, ...rest: unknown[]): Promise<boolean> {
    if (!this.current) return false
    if (typeof target === 'string') return this.ctx.get(Gate).allows(this.current, target, rest)
    const [ability, ...args] = rest as [string, ...unknown[]]
    return checkPolicy(this.ctx.get(target as PolicyClass<object>), ability, this.current, args)
  }

  async cannot<P extends object, A extends Abilities<P>>(
    policy: PolicyClass<P>,
    ability: A,
    ...args: AbilityArgs<P, A>
  ): Promise<boolean>
  async cannot(gate: string, ...args: unknown[]): Promise<boolean>
  async cannot(target: PolicyClass | string, ...rest: unknown[]): Promise<boolean> {
    return !(await (this.can as (t: unknown, ...r: unknown[]) => Promise<boolean>)(target, ...rest))
  }

  /** Like `can`, but throws: `UnauthorizedError` (401) for guests, `ForbiddenError` (403) otherwise. */
  async authorize<P extends object, A extends Abilities<P>>(
    policy: PolicyClass<P>,
    ability: A,
    ...args: AbilityArgs<P, A>
  ): Promise<void>
  async authorize(gate: string, ...args: unknown[]): Promise<void>
  async authorize(target: PolicyClass | string, ...rest: unknown[]): Promise<void> {
    if (!this.current) throw new UnauthorizedError()
    if (!(await (this.can as (t: unknown, ...r: unknown[]) => Promise<boolean>)(target, ...rest)))
      throw new ForbiddenError()
  }

  /** For API tokens: does the token allow `ability`? Session users always may (abilities scope tokens only). */
  tokenCan(ability: string): boolean {
    if (!this.current) return false
    return this.guard !== 'token' || (this.token !== undefined && tokenCan(this.token, ability))
  }
}

let dummy: Promise<string> | undefined
const dummyHash = (hash: Hash) => {
  dummy ??= hash.make(crypto.randomUUID())
  return dummy
}
