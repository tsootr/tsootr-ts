import { type Class, TsootrError } from '@tsootr/core'
import type { LockoutOptions } from './lockout'
import type { OtpConfig } from './otp'
import type { SignInLinksConfig } from './sign-in-links'
import type { TwoFactorConfig } from './two-factor'

/** What auth needs from the users repository (a `@tsootr/database` repository has all three). */
export type UserSource = {
  find(id: unknown): Promise<object | null>
  findBy(where: Record<string, unknown>): Promise<object | null>
  /** Used to store a rehashed password on login; without it the old hash stays. */
  update?(id: unknown, values: object): Promise<unknown>
}

/** A users repository class, or a lazy import of it (avoids import cycles from config files). */
export type UsersRepository = Class<UserSource> | (() => Promise<Class<UserSource>>)

/** Field names on the user row. Default `email`, `passwordHash` and `phone` (E.164). */
export type UserFields = { email?: string; password?: string; phone?: string }

/** One kind of user, in an app with several: where they are stored, and where the kind's pages are. */
export type KindConfig = {
  repository: UsersRepository
  /** Field names on this kind's rows; default the top-level `fields`. */
  fields?: UserFields
  /** Where `auth()` sends this kind's guests; default the top-level `loginRoute`. */
  loginRoute?: string
  /** Where `guest()` sends this kind's signed-in users; default the top-level `home`. */
  home?: string
}

export type AuthConfig = {
  /**
   * The users repository, for one kind of user (named `user`). For several kinds stored apart, a map of kinds, each
   * picked by the `users(kind)` middleware: `{ customer: { repository: … }, operator: { repository: … } }`.
   */
  users: UsersRepository | Record<string, KindConfig>
  fields?: UserFields
  passwords?: {
    algorithm?: 'argon2id' | 'argon2i' | 'argon2d' | 'bcrypt'
    memoryCost?: number
    timeCost?: number
    cost?: number
    rehashOnLogin?: boolean
  }
  /** Rate limit for `attempt()` and `attemptOtp()`, per email or phone + IP. Default `'5/min'`. */
  throttle?: string
  /** Where `auth()` sends guests on HTML requests: a route name or path. Default the `login` route, else `/login`. */
  loginRoute?: string
  /** Where `guest()` sends signed-in users. Default `/`. */
  home?: string
  /** TOTP two-factor authentication: issuer, drift window, recovery codes, how long a login waits for its code. */
  twoFactor?: TwoFactorConfig
  /** One-time codes for phone sign-in. */
  otp?: OtpConfig
  /**
   * Lock an account after repeated failed passwords (`Lockout`), per kind of user and email: `{ attempts: 5, decay:
   * '15m' }`. Off by default. Listen to `AccountLocked` to tell the user.
   */
  lockout?: LockoutOptions | false
  /** Passwordless sign-in links (`SignInLinks`): how long they work, and whether they sign in only once. */
  signInLinks?: SignInLinksConfig
}

/** The name of the only kind, when `users` is one repository. */
export const DEFAULT_KIND = 'user'

/**
 * The kinds of user of a config, each with its settings (top-level `fields`, `loginRoute` and `home` filled in).
 * Throws for a bad kind name: `web` and `token` are refused because `auth('web' | 'token')` names a guard.
 */
export function kindsOf(config: AuthConfig): Record<string, Required<Pick<KindConfig, 'repository'>> & KindConfig> {
  const defaults = { fields: config.fields, loginRoute: config.loginRoute, home: config.home }
  if (typeof config.users === 'function') return { [DEFAULT_KIND]: { ...defaults, repository: config.users } }
  const kinds = Object.entries(config.users)
  if (!kinds.length) throw new TsootrError('auth.no_users', 'config/auth.ts: `users` lists no kind of user')
  const out: Record<string, KindConfig> = {}
  for (const [name, kind] of kinds) {
    if (!/^[a-z][a-z0-9_]*$/.test(name))
      throw new TsootrError('auth.kind_name', `config/auth.ts: "${name}" is not a valid kind name (a-z, 0-9, _)`)
    if (name === 'web' || name === 'token')
      throw new TsootrError(
        'auth.kind_name',
        `config/auth.ts: a kind cannot be named "${name}": auth('web') and auth('token') name how a user signed in`,
      )
    out[name] = {
      repository: kind.repository,
      fields: { ...defaults.fields, ...kind.fields },
      loginRoute: kind.loginRoute ?? defaults.loginRoute,
      home: kind.home ?? defaults.home,
    }
  }
  return out
}

/**
 * Which kind of user a `Tokens` or `TwoFactor` works on: the only kind, or the one chosen with `for(kind)`. Several
 * kinds share their tables, told apart by `user_kind`.
 */
export class KindScope {
  constructor(
    readonly names: readonly string[] = [DEFAULT_KIND],
    private readonly bound?: string,
  ) {}

  get kind(): string {
    if (this.bound) return this.bound
    if (this.names.length === 1) return this.names[0] as string
    throw new TsootrError(
      'auth.kind_required',
      `Several kinds of users are configured (${this.names.join(', ')}): choose one with .for('<kind>')`,
    )
  }

  for(kind: string): KindScope {
    if (!this.names.includes(kind)) throw unknownKind(kind, this.names)
    return new KindScope(this.names, kind)
  }
}

export const unknownKind = (kind: string, names: readonly string[]) =>
  new TsootrError('auth.unknown_kind', `"${kind}" is not a kind of user in config/auth.ts (${names.join(', ')})`)

/** True for a `class` (not a lazy-import function): `config.users` accepts both. */
export const isClass = (v: unknown): v is Class =>
  typeof v === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(v))

/** Field value from a user row, by name. */
export const field = (user: object, name: string): unknown => (user as Record<string, unknown>)[name]
/** The user's `id` as a string; throws when the row has none. */
export const idOf = (user: object): string => {
  const id = field(user, 'id')
  if (id === undefined || id === null) throw new Error('The user has no id')
  return String(id)
}
