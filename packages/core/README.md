# @tsootr/core

The application and what every other package builds on. It provides:
- the lifecycle (RFC 0001): providers register, then boot in dependency order, then shut down in reverse;
- the container with `@inject`, and the unit-of-work `Context` (a request, a job, a command);
- config, and the environment checked at start-up (RFC 0003);
- modules (RFC 0002), typed errors, events, the logger and i18n;
- `Clock`, `Money` and state machines;
- the contracts that other packages implement: Cache, Lock, RateLimiter, SessionStore, PubSub, Tracer, Metrics.

There are no globals and no static shortcuts: a dependency comes from `ctx.get(X)` or from `@inject`.

```ts
// main.ts
export const createApp = () =>
  new Application({ root: import.meta.dir, modules, configs: configs() })
    .useProviders([HttpProvider, DatabaseProvider, QueueProvider])

// a service, made by the container with its dependencies
@inject(Clock, InvoiceRepository)
export class Invoicing {
  constructor(private readonly clock: Clock, private readonly invoices: InvoiceRepository) {}
  dueOn(days: number) { return this.clock.today(days) }
}

// money in minor units, never a float
Money.of(150_050n, 'KES').multiply(2).format()       // 'KES 3,001.00'
// a state machine: transitions are checked, and hooks can run on them
export const OrderStatus = states({ pending: ['paid', 'cancelled'], paid: ['shipped'], shipped: [], cancelled: [] })
```

| | |
|---|---|
| `Application` | `useProviders([...])`, `start()`, `shutdown()`, `resolve(X)`, `config(path)`, `handleSignals()` |
| `ServiceProvider` | `register()`, `boot()`, `drain()` (stop taking work; all providers drain before any shuts down), `shutdown()`; `static dependsOn` orders them |
| `@inject(...deps)`, `Container`, `token()` | Singleton, scoped (one per Context) and transient lifetimes; circular and scope errors name the whole chain |
| `Context` | `ctx.get(X)`, `ctx.app`, `ctx.kind` (`http`, `job`, `command`…), `ctx.signal` |
| `defineEnv`, `defineConfig` | The environment checked with `v` schemas, every problem listed at once; `v.secret()` values are redacted |
| `defineModule`, `fromModules` | A module's roles: routes, migrations, jobs, schedule, commands, listeners, mails… |
| `Clock`, `FakeClock` | `now()`, `today(offsetDays?)`, `atLocal(day, time, tz?)`, `add('24h')`, `timezone` |
| `Money`, `minorDigits` | Exact amounts in minor units (`bigint`) with ISO 4217 currencies: `of`, `add`, `subtract`, `multiply`, `percent`, `allocate`, `sum`, `format(locale)` |
| `states()` | State machines: `can(from, to)`, `next(from)`, `assert`, `values`; repositories apply them with `transition()` |
| `EventBus`, `Event` | Typed events; listeners run in process or, with @tsootr/queue, as jobs |
| `Logger` | JSON or pretty, with secrets redacted and the trace id attached. `log.targets`: stdout, stderr, files, and alerts to `discord`, `slack` or any `LogSink` (batched, rate-limited, `error` by default, flushed on shutdown; RFC 0003 §5) |
| `Translator`, `formatDate`, `formatMoney` | ICU messages per locale |
| Errors | `AppError`, and `NotFoundError`, `ForbiddenError`, `ConflictError`… which map to HTTP statuses |
| `Command`, `arg`, `flag` | Console commands (RFC 0009), run by `@tsootr/cli` |
| `Encrypter`, `hmac`, `safeEqual` | AES-256-GCM with key rotation, from `TSOOTR_APP_KEY` |

`@tsootr/core/internal` is for the kit's own packages, not for apps.
