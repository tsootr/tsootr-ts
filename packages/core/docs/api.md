# @tsootr/core: API

## `@inject`

| | |
|---|---|
| `@inject(A, B, …)` | The class is buildable by the container; the list names its constructor dependencies in order, and `tsc` checks the list against the constructor. Lifetime: **scoped** |
| `@inject.singleton(…)` | One instance per application |
| `@inject.transient(…)` | A new instance on every resolve |
| `@inject()` | No dependencies |

Registrations are inherited: a subclass without its own `@inject` uses its parent's. Standard (TC39) decorators;
no `experimentalDecorators`, no metadata.

## Tokens

| | |
|---|---|
| a class / abstract class | `PaymentGateway`: abstract classes are the "interfaces" |
| `token<T>(name)` | `InjectionToken<T>` for values: `const COMMISSION = token<number>('payments.commission_percent')` |
| `Token<T>`, `Resolved<K>`, `Class<T>` | Types |

## `Container`

| Method | |
|---|---|
| `singleton(token, impl?)` | `impl` = a class (built with its `@inject` deps) or a factory `(container) => value`; omitted = the token itself |
| `scoped(token, impl?)` | One per scope |
| `bind(token, impl)` | Transient |
| `instance(token, value)` | An existing value |
| `resolve(token)` | A binding, else an `@inject` class, else `BindingNotFoundError` |
| `has(token)` | Bound here or in a parent, or an `@inject` class |
| `when(Consumer).needs(token).give(impl)` | Contextual binding |
| `tag(tokens, name)` / `tagged(name)` | Collections |
| `swap(token, value)` / `restoreSwaps()` | Test overrides (on the root) |
| `createScope()` | Child container for one request, job or command |
| `dispose()` | Disposes the scope's own instances (`Symbol.asyncDispose` / `Symbol.dispose`), newest first |
| `build(Class)` | Construct a class with its `@inject` deps, without caching |

Rules: singletons are cached on the container that owns the binding (normally the root) and get their
dependencies from it, never from a request scope. A singleton that depends on a scoped class throws
`ScopeViolationError`. A cycle throws `CircularDependencyError`, also through factories.

## `ServiceProvider`

```ts
export class XProvider extends ServiceProvider /* implements ProviderHooks */ {
  static dependsOn = [OtherProvider]   // optional
  register() {}                         // bind only; resolving here throws ProviderError
  async boot() {}                       // after every register(), in dependency order
  async shutdown() {}                   // reverse boot order
}
```

The hooks and `dependsOn` are not declared on the base class, so apps using `noImplicitOverride` don't need
`override`. `ProviderHooks` gives the hook signatures for `implements`.

`defineGenerator({ kind, description, stubs, suffix?, files: (n) => [{ stub, target }], vars? })` makes a
`make:<kind>` command from a package's stub files (the app's `stubs/` win); `names(input, suffix)` gives the name's
parts (`class`, `file`, `kebab`, `snake`, `camel`, `base`, `dir`).

In `register()`, `this.commands([...])` contributes `tsootr` commands (tag `COMMANDS`) and
`this.describe('routes', () => data)` a `tsootr describe` section (tag `DESCRIBE`, `DescribeSection`).

## `Application` (extends `Container`)

| | |
|---|---|
| `new Application({ root?, configs? })` | `rootDir`, `configs`; the app is bound to itself (`@inject(Application)`) |
| `useProviders(list)` | Before `start()`; `providers` returns the list |
| `start({ signals? })` | `register()` all, then `boot()` in order. On a failed boot: shuts down the booted ones in reverse, then throws `ProviderError` with the original error as `cause`. `signals: true` installs SIGTERM/SIGINT → `shutdown()` → exit |
| `shutdown()` | Reverse order; idempotent; collects errors into an `AggregateError` |
| `isRunning` | |
| `sortProviders(list)` | The boot order (Kahn; listed order kept where dependencies allow). Throws on duplicates, providers missing from the list, and cycles (with the path) |

## Context (RFC 0001 §6)

Every unit of work (request, job, scheduled task, command) gets a `Context`, passed **explicitly** to handlers, jobs
and commands. There is no global `resolve()` or `currentApp()` for app code.

| | |
|---|---|
| `ctx.id` | The unit of work's id (UUIDv7); the request id in logs and responses |
| `ctx.kind` | `'http' \| 'job' \| 'schedule' \| 'command' \| 'test'` |
| `ctx.get(token)` | Resolve from the context's scope (one scoped instance per unit of work) |
| `ctx.t(key, params?)` | Translate in `ctx.locale`; a missing key returns the key |
| `ctx.app`, `ctx.scope`, `ctx.signal`, `ctx.log`, `ctx.locale` | |
| `createContext(app, { kind, id?, signal?, locale?, log? })` | For kernels and the test kit; dispose with `ctx.scope.dispose()` |

`@tsootr/core/internal` (kernels and the framework's own packages only, may change in any release): `runInContext`,
`currentContext`, `currentApp`, `afterCommit`, `Ambient`, `TransactionHooks`. They carry the transaction and log
correlation across async calls.

## Errors

All extend `TsootrError` (`code`, `message`): `BindingNotFoundError` (`container.binding_not_found`),
`CircularDependencyError`, `ScopeViolationError`, `ProviderError` (`app.provider`).

## Config and env

| | |
|---|---|
| `defineEnv(shape, source = process.env)` | Validates immediately with `v` schemas; typed, frozen result. Empty values count as missing. Throws `EnvError` listing **every** problem (`name  message`), with hints (`TSOOTR_APP_KEY` → `tsootr key:generate`). Secret values are never printed |
| `secretKeys(shape)` | Names of `v.secret()` variables, for redaction |
| `defineConfig(object)` | A config file's default export; returns the object, typed |
| `config(path)` | Typed read from the current app: `config('payments.commissionPercent')`. Paths and value types come from the app's `Config` (see below). Arrays are leaves |
| `app.config(path)` | Untyped read (`unknown` by default), used by packages |
| `app.setConfig(path, value)` | Override before `start()` (the test kit); config is deep-frozen at start |
| `Config`, `Typed<T>`, `ConfigPath<T>`, `ConfigValue<T, P>` | `declare module '@tsootr/core' { interface Config extends Typed<typeof configs> {} }` |

`v`, `ValidationError`, `sniffType` and `parseSize` are re-exported from `@tsootr/validation`.

## Errors

| Class | Status | Code |
|---|---|---|
| `TsootrError(code, message)` | — | base of everything tsootr throws |
| `AppError(code, message?, { status?, params?, cause? })` | 500 by default | base for errors shown to users; `code` is the translation key |
| `HttpError` | — | base for the classes below |
| `NotFoundError(resource?, id?)` | 404 | `<resource>.not_found` |
| `ForbiddenError(code?, message?)` | 403 | `auth.forbidden` |
| `UnauthorizedError(code?, message?)` | 401 | `auth.unauthenticated` |
| `ConflictError(code, params?, message?)` | 409 | yours, e.g. `booking.invalid_transition` |
| `BadRequestError(code?, message?)` | 400 | `http.bad_request` |
| `TooManyRequestsError(retryAfter?)` | 429 | `http.too_many_requests` |
| `ValidationError` | 422 | `validation.failed` (from `@tsootr/validation`) |

## Clock

Bound as a singleton; its time zone is `config('app.timezone')` (default UTC). At `start()` the app points
`v.date().future()/past()` at it.

| | |
|---|---|
| `now()` | `Date` |
| `today(offsetDays = 0, tz?)` | `'YYYY-MM-DD'` in the time zone |
| `add(duration)` / `subtract(duration)` | `Date` relative to now |
| `atLocal(date, 'HH:mm', tz?)` | The instant of a local wall-clock time; DST-safe |
| `FakeClock(tz?, start?)` | For tests: frozen time; `travelTo(instant)`, `advance(duration)`, `freeze()` |

`parseDuration('1h30m')` → ms. Units: `ms s m h d w`. Invalid input throws (never a silent 0).

## States

`states(transitions, { name?, onEnter?, onLeave? })`: each state lists the states it may move to; a target that is
not a state is a type error (and throws `states.unknown_state`).

| | |
|---|---|
| `.values` | Every state, for `text().oneOf(Status.values)` |
| `.type` | The union type: `type BookingStatus = typeof BookingStatus.type` |
| `.is(value)` | Type guard |
| `.can(from, to)` / `.next(from)` / `.final(state)` | Allowed? / reachable in one step / no way out |
| `.assert(from, to)` | Throws `ConflictError('<name>.invalid_transition', { from, to })` (409); name defaults to `state` |
| `.transition(from, to, change, row?)` | Assert, `onLeave[from]({ from, to, row })`, `change()`, `onEnter[to]({ from, to, row: result })`; what `repo.transition()` in `@tsootr/database` calls inside its transaction |

## Money

Immutable; integer minor units (`bigint`) + ISO 4217 currency; no floating point anywhere.

| | |
|---|---|
| `Money.of(amount, currency)` | Amount: bigint, safe integer, or digit string. Currency checked against Intl's list |
| `Money.from({ amount, currency })` / `Money.zero(c)` / `Money.sum(list, c?)` | |
| `add`, `subtract` | Same currency only (`money.currency_mismatch`) |
| `multiply(factor)` / `percent(p)` | Decimal factors (`'1.005'`, `2.5`); rounded **half away from zero** to the minor unit |
| `allocate([30, 40, 30])` | Splits without losing a cent; the remainder goes to the first shares |
| `negate`, `isZero`, `isPositive`, `isNegative`, `equals`, `compare` | |
| `toDecimal()` | `'2200.00'` (digits from Intl: EUR 2, JPY 0, KWD 3) |
| `format(locale, options?)` | `2 200,00 €` (fr), `€2,200.00` (en); exact for any size |
| `toJSON()` | `{ amount: '220000', currency: 'EUR' }` |
| `minorDigits(currency)` | |

## Events

| | |
|---|---|
| `class X extends Event<Payload>('dot.case_name') {}` | Define an event. `X['payload']` is the payload type |
| `bus.emit(X, payload)` | `bus = ctx.get(EventBus)`. Closures, then class listeners, in order. A synchronous listener's error rejects `emit` (so the emitter's transaction can roll back) |
| `bus.on(X, fn)` | Function listener; returns an unsubscribe function |
| `bus.listen(X \| [X, Y], ListenerClass, { queued?, queue?, tries?, backoff? })` | Class listener with `handle(payload, event)`, built by the container (scoped; give it `@inject(...)`). Registered explicitly, usually in the module's provider |
| queued listeners | Run **after the transaction commits** (`afterCommit`), never on rollback. Without `@tsootr/queue`: in-process in a fresh scope, errors logged. With it: `EventBus.dispatchQueued` sends them as jobs |
| `bus.listeners()` | The listener classes registered, by event |

## Logger

Bound as a singleton from `config('log')` (`{ level?, format?, targets?, redact?, bindings? }`; `level` defaults to
`LOG_LEVEL`, else `info`; `format` to `LOG_FORMAT`, else `json`); inject `Logger`. Under `tsootr start` / `tsootr dev`
the app binds `role` (`TSOOTR_ROLE`: `web`, `worker`, `scheduler`) on every line.

| | |
|---|---|
| `debug/info/warn/error(message, fields?)` | One JSON line (`time`, `level`, `msg`, fields); `format: 'pretty'` for terminals |
| `child(fields)` | Adds fields to every entry; children write to their parent's targets |
| `targets` | `{ type: 'stdout' }` (default), `{ type: 'stderr' }`, `{ type: 'file', path, keep? }` (`{date}` in the path: one file per day, older ones beyond `keep` deleted), `{ type: 'custom', write }`; each with its own `level` and `format`. `write` alone is one custom target |
| context fields | `requestId`, `jobId`, `originRequestId` (the request, schedule or command that started a job, kept through jobs that dispatch jobs), `userId`, `traceId`, `spanId` from the ambient context, automatically |
| redaction | Keys containing `password`, `secret`, `token`, `authorization`, `cookie`, `apikey`, `api_key`, `cardnumber`, `cvv` (case-insensitive, any depth), plus `redact` (e.g. `secretKeys(envShape)`) |
| safe serialisation | bigint → string, Date → ISO, `toJSON()` (Money), errors with `code`/`status`/`cause`/`stack`, cycles cut |
| `Logger.null()` | Writes nothing |

## Encryption and signatures (`Encrypter`)

Bound from `config('app.key')` and `config('app.previousKeys')` (`TSOOTR_APP_PREVIOUS_KEYS`, comma-separated). Encrypted
columns, signed URLs, magic links and two-factor secrets use it.

| | |
|---|---|
| `encrypt(plain)` / `decrypt(stored)` | AES-256-GCM, `v1.<iv>.<tag>.<data>`; decrypts with the current key or a previous one; `crypto.decrypt_failed` |
| `needsReencrypt(stored)` | Made with a previous key (`tsootr db:reencrypt` re-encrypts those columns) |
| `sign(data)` / `verify(data, signature)` | HMAC-SHA256 base64url; signs with the current key, verifies with any (constant time) |
| `configured` | `TSOOTR_APP_KEY` is set |
| `Encrypter.random(bytes?)` | Random base64url |
| `safeEqual(a, b)`, `hmac(key, data)`, `parseKeys(value)` | Helpers |

Rotating the key: make a new key with `tsootr key:generate --show`, set it as `TSOOTR_APP_KEY` with the old one first
in `TSOOTR_APP_PREVIOUS_KEYS`, deploy, run `tsootr db:reencrypt`, and once links signed before have expired, drop the
old key.

## Tracing and metrics (`Tracer`, `Metrics`)

Contracts with no-op implementations bound by default; `@tsootr/telemetry` binds ones that record and export. http,
queue, database and ai instrument themselves through them (they never import telemetry). Inject `Tracer` / `Metrics`.

| | |
|---|---|
| `tracer.span(name, { kind?, attributes?, parent? }, fn)` | Runs `fn` in a span: the context gains `span`, `traceId`, `spanId`, `traceparent` (so logs and dispatched jobs follow the trace); errors recorded and rethrown; always ended. `parent` is a W3C `traceparent` (default: the current span) |
| `tracer.current()` | The span the context is in |
| `tracer.enabled` / `metrics.enabled` | False for the no-op versions: skip building attributes |
| `span.updateName()`, `setAttributes()`, `recordError()` | |
| `metrics.increment(name, attributes?, by?)` | Counter |
| `metrics.record(name, value, attributes?)` | Histogram (durations in seconds) |
| `metrics.observe(name, read, attributes?)` | Gauge, read when metrics are collected |
| `BasicTracer` / `BasicMetrics` | In-memory versions (`finished` spans, `collect()`): for tests, and the base of exporters |
| `parseTraceparent(value)` | `{ traceId, spanId, sampled }`, or undefined when malformed |

What the packages record (OpenTelemetry semantic conventions):

| Package | Spans | Metrics |
|---|---|---|
| http | `GET /bookings/:id` (server; continues an incoming `traceparent`; 5xx recorded as errors) | `http.server.request.duration` |
| queue | `publish <job>` (producer, its `traceparent` saved in the envelope), `process <job>` (consumer, per attempt) | `messaging.process.duration` (by outcome), `tsootr.queue.waiting`, `tsootr.queue.oldest_age` |
| database | `SELECT bookings` (client; the operation and first table, never values) | `db.client.operation.duration` |
| ai | `invoke_agent <Agent>`, `chat <model>` (tokens), `execute_tool <name>` | |

## Instrumentation

What the packages did, reported in full (SQL with its parameters, request and response bodies, rendered mail) for
development tools such as `@tsootr/inspector`. Unlike spans, nothing is sampled or trimmed: an observer sees raw
data and redacts it itself. Nothing observes in production, where a report costs one boolean check.

```ts
import { Instrumentation, type Observation } from '@tsootr/core'

const off = app.resolve(Instrumentation).observe((o: Observation) => console.log(o.kind, o.requestId, o.data))
app.resolve(Instrumentation).report('query', () => ({ sql, params, ms })) // the closure runs only when observed
```

| | |
|---|---|
| `observe(fn)` | Every report from now on; returns a function that stops. An observer that throws is ignored |
| `report(kind, data, batch?)` | `data` is called only when something observes. The observation gets `at`, and `requestId`, `jobId`, `originRequestId`, `traceId`, `userId` from the context (or `batch`), and `role` (`TSOOTR_ROLE`) |
| `active` | Something observes: skip costly gathering otherwise |

| Kind | Reported by | Data |
|---|---|---|
| `request` | http, once the response body is read | method, url, path, route, routePath, status, ms, ip, headers, query, payload, responseHeaders, response (text types, up to 64 KB; never streams or files) |
| `exception` | http `ExceptionHandler`, every status | class, message, code, status, stack, cause, handlers, method, path |
| `query` | database | sql, params, ms, rows, transaction, error |
| `event` | core `EventBus.emit` | name, class, payload, listeners, queued |
| `job` | queue: `dispatched`, then `processed`, `retrying`, `failed` (in the job's batch, `originRequestId` the dispatching request) | id, name, queue, payload, attempt, tries, ms, error, stack; dispatch options |
| `schedule` | queue `Scheduler` | name, status, scheduledFor, ms, job, error |
| `mail` | mail, once rendered | mailable, from, to, cc, bcc, subject, html, text, attachments (name, type, size), queued, transport |
| `notification` | notification: `sending`, then `sent`, `manual` or `failed` | type, channel, recipientId, to, message, error |
| `ai` | ai, at the end of a run | agent, model, status, steps, usage, costUsd, messages, ms, error |

`log`, `cache`, `http_client` and `view` are reserved for observers that gather them themselves (`Logger.addTarget`,
`onView` from `@tsootr/vue`).

## i18n

`Translator` is bound from `lang/` (RFC 0002) and `config('i18n')` (`{ locales, default, fallback }`).
Files: `<locale>.json`, and `<locale>/<namespace>.json` merged under the file name.

| | |
|---|---|
| `ctx.t(key, params?)` | In the context's locale. Missing key → the key |
| messages | ICU subset: `{name}`, `{count, plural, =0 {…} one {# x} other {# xs}}`, `{gender, select, female {…} other {…}}`, nesting |
| fallback | `chain('it')` → `['it', 'en']` from `fallback`, then the default |
| `translator.translate(key, params, locale)` | Explicit locale (mail to a recipient, a job for a user) |
| `translator.pick(value, locale)` | Pick a locale from translated content (`{ fr, en, it }`), with the fallback chain |
| `translator.validation(locale)` | Pass to `ValidationError.messages(…)`; built-in English when a key is missing |
| `formatMoney(amount \| Money, currency, locale)` | |
| `formatDate(value, style, { locale, tz? })` | `'YYYY-MM-DD'` shown as is; a `Date` in `tz` (default UTC; pass the app clock's zone). Styles: `short`, `medium`, `long`, `full`, or Intl options |
| `Translator`: also `has`, `keys`, `add`, `fromDirectory` | |

## Contracts (in-memory drivers by default; `@tsootr/cache` binds the Postgres or Redis ones)

| Contract | Methods |
|---|---|
| `Cache` | `get`, `set(key, value, ttl?)`, `has`, `forget`, `increment`/`decrement`, `remember(key, ttl, fn)` (concurrent misses run `fn` once), `flexible(key, [fresh, stale], fn)`, `tags([...])` (+ `flush()`), `flush()` |
| `Lock` | `acquire(key, ttl)` → handle or null; `run(key, { ttl, wait? }, fn)`; released only by its owner; expires; `LockTimeoutError` |
| `RateLimiter` | `hit(key, '5/min')` → `{ allowed, remaining, retryAfter }`; `attempt(key, limit, fn)` → boolean; `enforce(key, limit)` → throws `TooManyRequestsError`; `reset(key)`. `parseRate('3/10min')` |
| `SessionStore` | `read(id)`, `write(id, data, ttl)`, `destroy(id)` |
| `PubSub` | `publish(topic, message)`, `subscribe(topic, (message, topic) => …)` → unsubscribe; `close()`. Not stored: subscribers get what is published while they listen |

Memory drivers: `MemoryCache` (values cloned, bigint and Date supported), `MemoryLock`, `MemoryRateLimiter`
(sliding window), `MemorySessionStore`, `MemoryPubSub` (one process: a failing handler does not stop the others). Each is one per application.
