import { Event } from '@tsootr/core'

/**
 * What @tsootr/auth emits on the app's `EventBus`, for audit logs, account lockout and notifications. Listeners run
 * in the request (or queued, after the commit); a `LoginAttempting` listener that throws stops the attempt. `kind` is
 * the kind of user (`user` in an app with one kind; see `users()`).
 */

/** Before credentials are checked (`attempt`, `attemptOtp`). Throw (e.g. a 423 `AppError`) to refuse it. */
export class LoginAttempting extends Event<{ kind: string; email?: string; phone?: string; ip: string | undefined }>(
  'auth.login_attempting',
) {}

/** A user is signed in (after the password, the one-time code, or the two-factor code). */
export class LoginSucceeded extends Event<{ kind: string; userId: string; ip: string | undefined }>(
  'auth.login_succeeded',
) {}

/** A wrong password (or unknown email), a wrong two-factor code, or too many attempts. */
export class LoginFailed extends Event<{
  reason: 'credentials' | 'otp' | 'two_factor' | 'throttled'
  kind: string
  email?: string
  phone?: string
  /** When known: the account the password or code was for. */
  userId?: string
  ip: string | undefined
}>('auth.login_failed') {}

export class LoggedOut extends Event<{
  kind: string | undefined
  userId: string | undefined
  ip: string | undefined
}>('auth.logged_out') {}

/** Two-factor authentication turned on (the first code was confirmed). */
export class TwoFactorEnabled extends Event<{ kind: string; userId: string }>('auth.two_factor_enabled') {}
export class TwoFactorDisabled extends Event<{ kind: string; userId: string }>('auth.two_factor_disabled') {}
export class RecoveryCodesRegenerated extends Event<{ kind: string; userId: string }>(
  'auth.recovery_codes_regenerated',
) {}
/** A recovery code was used up, to sign in or in `TwoFactor.verify()`: warn the user, and tell how many are left. */
export class RecoveryCodeUsed extends Event<{ kind: string; userId: string; remaining: number }>(
  'auth.recovery_code_used',
) {}

/** An API token was created (never carries the token itself). */
export class TokenCreated extends Event<{
  kind: string
  userId: string
  tokenId: string
  name: string
  abilities: string[]
}>('auth.token_created') {}

/** A one-time code was sent (never carries the code). */
export class OtpSent extends Event<{ destination: string; purpose: string; channel: string }>('auth.otp_sent') {}

/** One token (`tokenId`) or all of a user's tokens (`userId`, `all`) were revoked. */
export class TokenRevoked extends Event<{
  kind: string
  tokenId?: string
  userId?: string
  all?: boolean
}>('auth.token_revoked') {}
