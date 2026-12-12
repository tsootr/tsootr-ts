/**
 * @tsootr/auth: who is making the request (`ctx.auth`, from the session or a Bearer token), password, emailed
 * sign-in link and phone + one-time-code sign-in, account lockout and the breached-password check, API tokens, TOTP
 * two-factor, and policies and gates.
 *
 * ```ts
 * const user = await ctx.auth.attempt(input.email, input.password)       // or attemptOtp(phone, code)
 * await ctx.auth.authorize(InvoicePolicy, 'pay', invoice)               // 401 / 403
 * ```
 */
import './types'

export { Auth, type AuthDeps, type KindName, PENDING_KEY, SESSION_KEY, sessionKey, type UserOf } from './auth'
export { BreachedPasswords, notBreached } from './breached'
export type { AuthConfig, KindConfig, UserFields, UserSource, UsersRepository } from './config'
export {
  LoggedOut,
  LoginAttempting,
  LoginFailed,
  LoginSucceeded,
  OtpSent,
  RecoveryCodesRegenerated,
  RecoveryCodeUsed,
  TokenCreated,
  TokenRevoked,
  TwoFactorDisabled,
  TwoFactorEnabled,
} from './events'
export { Hash } from './hash'
export { AccountLocked, AccountLockedError, Lockout, type LockoutOptions } from './lockout'
export { ability, auth, authenticate, can, guest, users } from './middleware'
export { Otp, type OtpConfig, type OtpMessage, type OtpSender } from './otp'
export { type Abilities, type AbilityArgs, Gate, Policy } from './policy'
export { AuthProvider, MakePolicyCommand, PruneOtpCommand, userSource } from './provider'
export {
  isLocalPath,
  SignInLinkError,
  type SignInLinkReason,
  SignInLinks,
  type SignInLinksConfig,
} from './sign-in-links'
export { type AccessToken, Tokens, tokenCan } from './tokens'
export {
  base32Decode,
  base32Encode,
  hotp,
  otpauthUri,
  type TotpOptions,
  totpCode,
  totpCounter,
  totpSecret,
  verifyTotp,
} from './totp'
export { TwoFactor, type TwoFactorConfig } from './two-factor'
