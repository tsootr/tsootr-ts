# Changelog

Every `@tsootr/*` package and `create-tsootr` share one version.

## 0.6.0

Two commands of cslug's CLI that tsootr was missing, already named in its docs.

- @tsootr/cli: `tsootr start` runs every process of `tsootr.toml` in one container under a supervisor, for hosts
  that run a single service. `scale.min` instances each (the scheduler exactly one); the platform's `PORT` replaces
  the manifest's port; a crashed process restarts with backoff; SIGTERM drains them all. Off a terminal the output
  is not prefixed, so JSON log lines stay JSON. `startSpecs()` returns what it runs. RFC 0009 lists the verb.
- @tsootr/cli: `tsootr dev:cert <hosts>`, a certificate for local HTTPS from mkcert's local CA, with `TLS_CERT`,
  `TLS_KEY` and `TSOOTR_APP_URL` written to `.env` (which `tsootr serve` reads). `setEnvValue()` edits `.env` text.
- @tsootr/cli: `Supervisor` takes `prefix: false`; `processSpec()` takes `platformPort`.
- @tsootr/http: `serve --port`'s help states the order the code uses: `PORT`, then `http.port`, then 3000.

## 0.5.0

Sign-in links, account lockout and the breached-password check in @tsootr/auth; a Content-Security-Policy, a per-IP
limit, an IP filter and `security.txt` in @tsootr/http. Ported from cslug's `auth` and `security` packages, and aware
of the kinds of users of 0.4.0. Nothing changes until an app turns them on.

- @tsootr/auth: `SignInLinks`, passwordless sign-in by email. `create(user, { redirect, lifetime })` signs a token
  with the app key (no table); `consume(token)` returns the user and the redirect, once (a `Lock` on its nonce). A
  refused link throws `SignInLinkError` (400 `auth.sign_in_link_invalid`, `_expired` or `_used`, with `reason`).
  `SignInLinks.for(kind)` with several kinds of users; a link signs in only on its own kind. `auth.signInLinks`
  sets the lifetime (default `'30m'`) and `singleUse`. `isLocalPath()` checks redirects.
- @tsootr/auth: `auth.lockout: { attempts, decay }` locks an account after repeated failed passwords, per kind and
  email. `attempt()` then refuses a locked account with `AccountLockedError` (423 `auth.account_locked`,
  `params.retryAfter`) before checking its password, and emits `AccountLocked`. `Lockout.unlock(email, kind)` for
  support screens. Off by default.
- @tsootr/auth: `notBreached()`, a `refineAsync` check against HaveIBeenPwned's range API (k-anonymity, padded),
  failing open; `BreachedPasswords.fake()` for tests.
- @tsootr/http: `csp()`, `ipLimit()`, `ipFilter()` and `ipInRange()` in `@tsootr/http/middleware`, and `http.csp`,
  `http.limit`, `http.ipFilter` and `http.securityTxt` to apply them to the whole app. `csp()` sets `ctx.nonce`,
  which `<Assets>` already used. CSP stays opt-in.
- @tsootr/testing: `assertView(Page, (props) => …)` on a request, with @tsootr/vue: the page it rendered and its
  props (from `Views.onRender`).
- @tsootr/mail: `MailFake.assertQueued()`, like `assertSent()` for mails given to `queue()`.
- @tsootr/database: a seeder receives the app (`seeder(async (app) => …)`), for services such as repositories.
  `db:seed` runs modules in the order `main.ts` lists them, then unlisted folders by name (it was by name only).

## 0.4.0

Several kinds of users, each in its own table: customers, tour operators and staff of a travel site, for example, on
their own subdomains and on the API. Apps with one kind of user change nothing.

- @tsootr/auth: `users` in config/auth.ts takes a map of kinds: `{ customer: { repository }, operator: { repository,
  home, loginRoute, fields } }`. One repository is still one kind, named `user`.
- @tsootr/auth: the `users(kind)` middleware makes a route group about one kind: sign-in, `auth()`, `guest()` and
  `ctx.auth.user()` work on that kind, and only its tokens are accepted. `ctx.auth.kind` tells which kind.
- @tsootr/core: `interface AuthUsers` types each kind (`ctx.auth.user('operator')` is an `Operator`), and
  `SignedInUser` is any of them (`ctx.user`).
- @tsootr/auth: `Tokens.for(kind)` and `TwoFactor.for(kind)`. Required when several kinds are configured.
  Migration `00000000_000006_tsootr_auth_kinds` adds `user_kind` to the token and two-factor tables; existing rows
  belong to `user`. Run `db:migrate`.
- @tsootr/auth: auth events carry `kind`. An event-payload assertion that compares the payload exactly (`toEqual`)
  needs it added.
- @tsootr/auth: `Tokens.create`, `list` and `revokeAll` accept any user row (only its `id` is read).
- @tsootr/testing: `actingAs(user, { kind })`, `createToken(user, { kind })`, and `t.auth.user(kind)`.

## 0.3.0

Breaking: some query operators are renamed, so that every negation starts with `not` and names say what they do in
any database. The old names are gone:

| 0.2 | 0.3 |
|---|---|
| `notIn([…])` | `notInList([…])` |
| `notNull()` | `isNotNull()` |
| `ilike(pattern)` | `like(pattern, { ignoreCase: true })` |

- @tsootr/database: `notLike(pattern, { ignoreCase })`, the opposite of `like()`.
- @tsootr/database: grouped conditions. `where()` and `orWhere()` also take a function, which gets an empty query and
  returns it with conditions; they are kept together in parentheses:
  `where({ customerId }).where((q) => q.where({ status: 'overdue' }).orWhere({ status: 'sent' }))`.
- @tsootr/database: fix: `orWhere()` on a table with `softDeletes()` could return deleted rows, because the
  soft-delete condition only applied to the conditions before it. It now applies to the whole query.

## 0.2.3

- @tsootr/auth: an app can now react when someone signs in with a recovery code, which usually means they lost their
  phone. `auth.usedRecoveryCode` is true after `completeTwoFactor()` accepted one, so the handler can send the user to
  set up two-factor authentication again. Each recovery code used emits `RecoveryCodeUsed` with the number left, for
  a warning mail. `TwoFactor.check()` is `verify()` that also says which kind of code matched.

## 0.2.2

- Shutdown drains before it closes (RFC 0001 §3, §5). Providers get an optional `drain()` hook: stop taking work and
  let what is running finish. Every booted provider drains, all at once, before any `shutdown()` runs. The HTTP server
  and the queue workers now drain there, so a request or a job still running at SIGTERM can use the database, the
  cache and the other connections. Before, the database could close under it (a 500).
- A provider that takes work should stop it in `drain()`, not `shutdown()`; `shutdown()` only releases resources.

## 0.2.1

- @tsootr/mail: the `alibaba` transport sends through Alibaba Cloud DirectMail's `SingleSendMail` API
  (`accessKeyId`, `accessKeySecret`, `region`). The API has no Cc, at most 2 Bcc, no attachments and no custom
  headers, so such a message is refused (`mail.unsupported`) and the error points to DirectMail's SMTP service.
  New apps read `ALIBABA_ACCESS_KEY_ID`, `ALIBABA_ACCESS_KEY_SECRET` and `ALIBABA_MAIL_REGION`.
- @tsootr/mail: Resend tags are sent with only the characters Resend accepts (`users.welcome` → `users_welcome`),
  and a distinct name each (`tag`, `tag_2`…). The default tag, the mail's name, has a dot.
- @tsootr/mail: inline images. An attachment with a `cid` is shown in the HTML (`<img src="cid:logo">`) and sent in
  multipart/related; `render()` fails with `mail.missing_inline` when the HTML shows a `cid:` no attachment has.
  Resend and Postmark send the content id; Brevo, which cannot, refuses with `mail.unsupported`.
- @tsootr/mail: `attachments` in the send options (`send`, `queue`, `render`) add files for one send;
  `fileAttachment(path)` and `diskAttachment(disk, key)` read a file into an attachment. An attachment's type defaults
  to its extension's MIME type.
- @tsootr/core: a SIGTERM or SIGINT sent again during shutdown joins the shutdown in progress instead of killing the
  process (exit 143), and a `shutdown()` called during another waits for it.

## 0.2.0

- Log alerts (RFC 0003 §5): `log.targets` sends entries to `discord` and `slack` (an incoming-webhook URL), to SMS
  (`smsAlerts()` from @tsootr/notification), or to any `LogSink` you write. They are batched and rate-limited, sent in
  the background, never thrown into the app, `error` by default, and flushed when the app shuts down. What a
  destination logs while sending never goes back to it. `formatAlert()` formats a batch as a chat message or a line.
- A fifth log level, `emergency` (`log.emergency()`, `LOG_LEVEL=emergency`): the app cannot work. OTLP exports it as
  FATAL. Route it to the alerts that wake someone up: `smsAlerts({ level: 'emergency' })`.

## 0.1.2

- `make:validator` creates a `Validator` class (a schema, an `after()` hook, `@inject`), as its description always
  said, instead of a plain schema.
- Generators refuse to create a folder beside a file of the same role (`schemas/` beside `schemas.ts`, which
  RFC 0002 rule 1 forbids and `doctor` reports), and say how to move the file.
- @tsootr/validation: `transform()` and the rules chained after it run only once every rule before them passed,
  including `refine()` and `refineAsync()`. A failed refinement used to let the transform run on the invalid value,
  so `refine(isJson).transform(JSON.parse)` threw a `SyntaxError` (a 500) instead of a `ValidationError` (a 422).

## 0.1.1

- `tsootr build --static [--out dist]` (@tsootr/vue, RFC 0012 §8) renders the app's pages to files for a static host.
  It starts from the GET routes without parameters and `vue.static.paths`, then follows the internal links. It
  copies `public/` and writes `404.html`. A broken internal link fails the build.
- The health probes (`/_health`, `/health/*`) are in a `static: false` route group, so static builds leave them out.
- @tsootr/testing now type-checks in an app without @tsootr/database or @tsootr/queue installed.
- New apps keep their config in one file per namespace (`config/app.ts`, `config/database.ts`, `config/mail.ts`…),
  listed in `config/index.ts` (RFC 0003 §4), instead of one `config/index.ts`. `config/index.ts` also types
  `app.config()` paths now.
- Docs: the core README names `start()` and `static dependsOn`; no text mentions a `key:rotate` command, which does
  not exist; the database README says `db:diff` only shows the drift.

## 0.1.0

The first public release. Targets the Tsootr Spec 0 (draft), RFCs 0001–0012, and passes its conformance suite.

- **Core:**
  - `@tsootr/validation`, `@tsootr/core`, `@tsootr/http`, `@tsootr/database`;
  - `@tsootr/queue`, `@tsootr/cache`, `@tsootr/auth`, `@tsootr/mail`, `@tsootr/notification`, `@tsootr/storage`,
    `@tsootr/telemetry`;
  - `@tsootr/cli`, `@tsootr/testing`.
- **Views:** `@tsootr/vue`, for Vue pages rendered on the server and islands (RFC 0012).
- **Starters:** `bun create tsootr <dir> --template default|shop|booking|invoicing`.
