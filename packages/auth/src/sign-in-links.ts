import {
  AppError,
  type Clock,
  type Duration,
  type Encrypter,
  type Lock,
  parseDuration,
  type SignedInUser,
} from '@tsootr/core'
import { idOf, KindScope, type UserSource } from './config'

export type SignInLinksConfig = {
  /** How long a link works (default `'30m'`). */
  lifetime?: Duration
  /** A link signs in once (default true); a second use is refused as `used`. */
  singleUse?: boolean
}

/** Why a sign-in link was refused. */
export type SignInLinkReason = 'invalid' | 'expired' | 'used'

/** 400 `auth.sign_in_link_<reason>`: show the reason and offer to send a new link. */
export class SignInLinkError extends AppError {
  constructor(readonly reason: SignInLinkReason) {
    super(
      `auth.sign_in_link_${reason}`,
      reason === 'expired'
        ? 'This sign-in link has expired. Ask for a new one.'
        : reason === 'used'
          ? 'This sign-in link was already used. Ask for a new one.'
          : 'This sign-in link is not valid.',
      { status: 400 },
    )
  }
}

/** `/bookings?x=1` yes; `//evil.com`, `https://…`, `/\evil` no. For redirects taken from a request. */
export const isLocalPath = (path: string): boolean =>
  path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\')

type Payload = { k: string; u: string; r?: string; e: number; n: string }
const b64 = (s: string) => Buffer.from(s).toString('base64url')

/**
 * Passwordless sign-in links, sent by email. The token is signed with the app key and carries the kind of user, the
 * user, the redirect and the expiry, so no table is needed; "single use" is a `Lock` on its nonce (shared between
 * processes with @tsootr/cache). With several kinds of users, `for(kind)` chooses whose links, and a link only
 * signs in on its own kind.
 *
 * ```ts
 * const { token } = ctx.get(SignInLinks).create(user, { redirect: '/bookings' })   // mail route('login.link', { token })
 * const { user, redirectTo } = await ctx.get(SignInLinks).consume(token)          // then ctx.auth.login(user)
 * ```
 */
export class SignInLinks {
  constructor(
    private readonly keys: () => Encrypter,
    private readonly users: (kind: string) => Promise<UserSource>,
    private readonly lock: () => Lock,
    private readonly clock: () => Clock,
    private readonly options: SignInLinksConfig = {},
    private readonly scope = new KindScope(),
  ) {}

  /** The links of one kind of user (needed when config/auth.ts lists several). */
  for(kind: string): SignInLinks {
    return new SignInLinks(this.keys, this.users, this.lock, this.clock, this.options, this.scope.for(kind))
  }

  // the kind is signed too, so a link made for one kind cannot be replayed on another
  private sign = (data: string) => this.encrypter().sign(`sign-in-link:${data}`)

  private encrypter(): Encrypter {
    const keys = this.keys()
    if (!keys.configured) throw new Error('Sign-in links need the app key (config app.key)')
    return keys
  }

  /** A token for the user. `redirect` must be a path on this site (`/bookings`). Put it in a URL with `route()`. */
  create(user: object, options: { redirect?: string; lifetime?: Duration } = {}): { token: string; expiresAt: Date } {
    if (options.redirect !== undefined && !isLocalPath(options.redirect))
      throw new Error(`A sign-in link's redirect must be a local path, got "${options.redirect}"`)
    const expires = this.clock().now().getTime() + parseDuration(options.lifetime ?? this.options.lifetime ?? '30m')
    const payload: Payload = {
      k: this.scope.kind,
      u: idOf(user),
      e: expires,
      n: crypto.randomUUID(),
      ...(options.redirect ? { r: options.redirect } : {}),
    }
    const data = b64(JSON.stringify(payload))
    return { token: `${data}.${this.sign(data)}`, expiresAt: new Date(expires) }
  }

  /**
   * The user and where to send them (the link's redirect, else `/`). Throws `SignInLinkError` when the token is
   * invalid (or for another kind of user), expired or already used. It does not sign in: call `ctx.auth.login(user)`.
   */
  async consume<U extends object = SignedInUser>(
    token: string,
  ): Promise<{ user: U; kind: string; redirectTo: string }> {
    const kind = this.scope.kind
    const [data, signature] = String(token).split('.')
    if (!data || !signature || !this.encrypter().verify(`sign-in-link:${data}`, signature))
      throw new SignInLinkError('invalid')
    let payload: Payload
    try {
      payload = JSON.parse(Buffer.from(data, 'base64url').toString())
    } catch {
      throw new SignInLinkError('invalid')
    }
    if (payload.k !== kind) throw new SignInLinkError('invalid')
    const left = payload.e - this.clock().now().getTime()
    if (left <= 0) throw new SignInLinkError('expired')
    if (this.options.singleUse !== false && !(await this.lock().acquire(`sign-in-link:${payload.n}`, left)))
      throw new SignInLinkError('used')
    const user = await (await this.users(kind)).find(payload.u)
    if (!user) throw new SignInLinkError('invalid')
    return { user: user as U, kind, redirectTo: payload.r && isLocalPath(payload.r) ? payload.r : '/' }
  }
}
