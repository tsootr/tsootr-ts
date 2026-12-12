# @tsootr/auth

Who is making the request, and what they may do:
- Sign-in by password, by a link sent by email, or by phone with a one-time code (the usual way in markets where
  email is rare).
- Account lockout after repeated failed passwords, and the breached-password check.
- Sessions for web pages, and API tokens with abilities.
- TOTP two-factor authentication, with recovery codes.
- Policies and gates.

```ts
// config/auth.ts, listed in config/index.ts
export default (_env: Env) => ({
  users: () => import('../modules/accounts/repositories/user-repository').then((m) => m.UserRepository),
  otp: { channel: 'sms', lifetime: '10m' },
}) satisfies AuthConfig

// modules/accounts/handlers/phone-login.ts
export async function sendCode(ctx: HttpContext) {
  const { phone } = await ctx.request.validate(PhoneValidator)
  await ctx.get(Otp).send(phone, { locale: ctx.locale })
  return redirect().to('/login/phone/verify')
}
export async function verifyCode(ctx: HttpContext) {
  const { phone, code } = await ctx.request.validate(CodeValidator)
  const user = await ctx.auth.attemptOtp(phone, code)
  if (!user) return redirect().back().withErrors({ code: [ctx.t('auth.otp.invalid')] })
  return ctx.auth.twoFactorPending ? redirect().to('/two-factor') : redirect().intended('/')
}

// anywhere after authenticate()
await ctx.auth.authorize(InvoicePolicy, 'pay', invoice) // 401 for guests, 403 otherwise
```

| | |
|---|---|
| `ctx.auth` | `user()` (401 for guests), `userOrNull()`, `check()`, `id`, `kind`, `guard` (`web` or `token`), `can` / `cannot` / `authorize`, `tokenCan(ability)` |
| `attempt(email, password)` | Throttled per email + IP (429). With `auth.lockout`, a locked account is refused (423 `auth.account_locked`) before its password is checked. Takes the same time whether or not the email exists, and rehashes the password when the hashing parameters change. Starts the login: if the user has two-factor on, `twoFactorPending` is true and `completeTwoFactor(code)` finishes it, with an app code or a recovery code (`usedRecoveryCode` then tells which) |
| `attemptOtp(phone, code)` | Phone sign-in, throttled the same way; two-factor still applies. Null for a wrong code or a phone no user has. For sign-up: `ctx.get(Otp).verify(phone, code)`, create the user, then `login(user)` |
| `login(user)`, `logout()` | New session id (no fixation) and a new CSRF token |
| `SignInLinks` | `create(user, { redirect?, lifetime? })` → `{ token, expiresAt }`; `consume(token)` → `{ user, kind, redirectTo }`, then `ctx.auth.login(user)`. Signed with the app key, no table; single use through a `Lock` (shared with @tsootr/cache). Refused: `SignInLinkError` (400 `auth.sign_in_link_invalid`, `_expired`, `_used`; `reason`). `isLocalPath(path)` checks a redirect taken from a request |
| `Lockout` | With `lockout: { attempts: 5, decay: '15m' }`: per kind and email (an unknown email locks the same way, so a lock reveals nothing), counted in the `Cache`. `unlock(email, kind)`, `lockedUntil`, `failed`, `succeeded`. `AccountLocked` (`{ kind, email, userId?, ip, until }`) to tell the user; `AccountLockedError` carries `params.retryAfter` |
| `notBreached()` | A check for `refineAsync`: `v.string().min(12).refineAsync(notBreached(), { message: 'validation.password_breached' })`. HaveIBeenPwned's range API: only the first 5 characters of the password's SHA-1 leave the server. Fails open (a warning) when the API is down. Tests: `BreachedPasswords.fake(['leaked'])` returns its restore function |
| `Otp` | `send(phone, { purpose?, channel?, locale? })`, `verify(phone, code, purpose?)`, `prune()`, `useSender(fn)` |
| `Tokens` | `create(user, { name, abilities?, expiresIn? })` returns the plain text once; `verify`, `list`, `revoke`, `revokeAll`. Tokens look like `<id>.<secret>`; only a SHA-256 of the secret is stored |
| `TwoFactor` | `enable(user, account)` → `{ secret, uri }` (show the URI as a QR code); `confirm(user, code)` → recovery codes (`abcd-efgh-2345-wxyz`, each works once); `verify`, `check` (`'app'`, `'recovery'` or null), `remainingRecoveryCodes`, `regenerateRecoveryCodes`, `disable` |
| Middleware | `authenticate()` (in the web and api groups), `users(kind)`, `auth(guard?)`, `guest()`, `ability('invoices:read')`, `can('admin.access')` |
| `Policy`, `Gate` | A policy is an `@inject()` class with methods `(user, resource) => boolean` and an optional `before(user)`. A gate is a named check: `app.resolve(Gate).define('admin.access', (user) => …)` |
| Events | `LoginAttempting` (throw to refuse), `AccountLocked`, `LoginSucceeded`, `LoginFailed` (`credentials`, `otp`, `two_factor`, `throttled`), `LoggedOut`, `OtpSent`, `TokenCreated`, `TokenRevoked`, `TwoFactorEnabled`, `TwoFactorDisabled`, `RecoveryCodesRegenerated`, `RecoveryCodeUsed` (`remaining`) |

**Several kinds of users** (customers, tour operators, staff…), each in its own table:
- **Config:** `users` lists the kinds: `{ customer: { repository }, operator: { repository, home, loginRoute, fields } }`.
  One repository is one kind, named `user`. `web` and `token` can't be kind names: they name guards.
- **Types:** `declare module '@tsootr/core' { interface AuthUsers { customer: Customer; operator: Operator } }`.
  `ctx.user` is then any of them, and `ctx.auth.user('operator')` is an `Operator`, or a 401.
- **Routes:** `users('operator')` on a route group, such as a subdomain's, makes its requests about operators: sign-in,
  `auth()`, `guest()`, `user()`. Each kind has its own session key, so one session can hold a customer and an
  operator without either seeing the other's pages.
- **Tokens, two-factor and sign-in links:** token and two-factor rows carry `user_kind`. Choose the kind with
  `ctx.get(Tokens).for('operator')`, `TwoFactor.for(kind)` and `SignInLinks.for(kind)`; a sign-in link only signs in
  on its own kind. A token is refused on another kind's `users()` group; on a route without `users()`, its
  kind is the token's.

**One-time codes:**
- **Storage:** codes are stored only as an HMAC under the app key, bound to their purpose and phone, so a leaked table reveals nothing.
- **Use:** a code works once, expires after `lifetime`, and is used up after `maxAttempts` wrong guesses (default 5). A new code cancels the older ones.
- **Rate limit:** sending is limited per phone and purpose, `'3/10min'` by default. This guards against SMS pumping, which costs money.
- **Transactions:** codes and wrong guesses are written outside the request's transaction, so a rollback can't give guesses back.
- **Delivery:** with `NotificationProvider` listed, codes go to its `sms` or `whatsapp` channel straight away, never through a job or a delivery record.
  - SMS text comes from the `auth.otp.sms` translation (`{code}`, `{minutes}`), with an English fallback.
  - WhatsApp needs an approved authentication template named `otp_code`.
  - With no channel, development logs the code; production refuses to send.

**Commands:** `make:policy <module> <Name>`, and `auth:prune-otp` (run it daily).

**Migrations** (module `auth`): `00000000_000004_tsootr_auth` creates `tsootr_access_tokens`, `tsootr_two_factor` and
`tsootr_otp_codes`; `00000000_000006_tsootr_auth_kinds` adds `user_kind` to the first two.
