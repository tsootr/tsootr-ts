import { configure as configureValidation } from '@tsootr/validation'
import { Clock } from './clock'
import { ConsoleIO } from './command'
import { type Config, type ConfigPath, type ConfigValue, deepFreeze, getPath, setPath } from './config'
import { Container } from './container'
import {
  Cache,
  Lock,
  MemoryCache,
  MemoryLock,
  MemoryPubSub,
  MemoryRateLimiter,
  MemorySessionStore,
  PubSub,
  RateLimiter,
  SessionStore,
} from './contracts'
import { Encrypter, parseKeys } from './encrypter'
import { ProviderError } from './errors'
import { EventBus } from './events'
import { type I18nConfig, Translator } from './i18n'
import { Instrumentation } from './instrumentation'
import { Logger, type LoggerOptions } from './logger'
import { fromModules, type ModuleDefinition } from './modules'
import { dependenciesOf, type ProviderClass, type ProviderHooks, type ServiceProvider } from './provider'
import { Metrics, NoopMetrics, NoopTracer, Tracer } from './telemetry'

export type ApplicationOptions = {
  /** The app's root directory (where tsootr.toml, config/, modules/ and lang/ live; RFC 0002). */
  root?: string
  /** Config objects, by namespace: what `config/index.ts` builds from its files (`configs()`). */
  configs?: Record<string, unknown>
  /** The app's modules (`modules/<name>/index.ts`, `defineModule`), in the order their contributions apply. */
  modules?: readonly ModuleDefinition[]
}

type State = 'created' | 'registered' | 'starting' | 'running' | 'stopping' | 'stopped'

/**
 * The application: the root container plus provider orchestration. Built in `main.ts` (RFC 0002), started by a
 * kernel (`tsootr serve`, `queue:work`, …) or by the test kit.
 */
export class Application extends Container {
  /** The app's root directory. */
  readonly rootDir: string
  /** The modules listed in `main.ts`. Packages read their roles with `fromModules(app.modules, role)`. */
  readonly modules: readonly ModuleDefinition[]
  protected _configs: Record<string, unknown>
  protected providerClasses: ProviderClass[] = []
  protected booted: (ServiceProvider & ProviderHooks)[] = []
  protected state: State = 'created'
  private signalHandler?: () => void
  private signalled = false
  private stopping?: Promise<void>

  constructor(options: ApplicationOptions = {}) {
    super()
    this.rootDir = options.root ?? process.cwd()
    this.modules = options.modules ?? []
    const names = this.modules.map((m) => m.name)
    const twice = names.find((n, i) => names.indexOf(n) !== i)
    if (twice) throw new ProviderError(`The module "${twice}" is listed twice (main.ts).`)
    this._configs = options.configs ?? {}
    this.instance(Application, this)
    this.singleton(Clock, () => new Clock((this.config('app.timezone') as string | undefined) ?? 'UTC'))
    this.singleton(Logger, () => {
      const options = (this.config('log') as LoggerOptions | undefined) ?? {}
      // the process name (`[processes.<name>]` of tsootr.toml, set by `tsootr dev` and the platform) on every line
      const name = process.env.TSOOTR_PROCESS
      // alerts say which app, environment and process they come from
      const title = [this.config('app.name') ?? 'app', this.config('app.env'), name].filter(Boolean).join(' · ')
      return new Logger({
        title,
        ...options,
        app: this,
        ...(name ? { bindings: { process: name, ...options.bindings } } : {}),
      })
    })
    this.singleton(EventBus, (c) => new EventBus(this, c.resolve(Logger)))
    this.singleton(Translator, () =>
      Translator.fromDirectory(`${this.rootDir}/lang`, (this.config('i18n') as I18nConfig | undefined) ?? {}),
    )
    this.singleton(
      Encrypter,
      () =>
        new Encrypter(
          this.config<string | undefined>('app.key'),
          parseKeys(this.config<string | string[] | undefined>('app.previousKeys')),
        ),
    )
    // in-memory drivers until @tsootr/cache binds the Postgres (or Redis) ones
    this.singleton(Cache, () => new MemoryCache())
    // no-op until @tsootr/telemetry binds real ones
    this.singleton(Tracer, () => new NoopTracer())
    this.singleton(Metrics, () => new NoopMetrics())
    this.singleton(Instrumentation, () => new Instrumentation())
    this.singleton(Lock, () => new MemoryLock())
    this.singleton(RateLimiter, () => new MemoryRateLimiter())
    this.singleton(SessionStore, () => new MemorySessionStore())
    this.singleton(PubSub, () => new MemoryPubSub())
    this.singleton(ConsoleIO, () => new ConsoleIO())
  }

  /** All config sections. Read-only once the app has started. */
  get configs(): Readonly<Record<string, unknown>> {
    return this._configs
  }

  /**
   * Config at a dotted path, typed from the app's `Config` (`app.config('payments.driver')`), or undefined.
   * Untyped paths take an explicit type: `app.config<string>('x.y')`.
   */
  config<P extends ConfigPath<Config>>(path: P): ConfigValue<Config, P>
  config<T = unknown>(path: string): T
  config(path: string): unknown {
    return getPath(this._configs, path)
  }

  /**
   * Override a config value before start (the test kit does this: `testApp({ config: { 'payments.driver': 'fake' } })`).
   * After start, config is frozen.
   */
  setConfig(path: string, value: unknown): this {
    if (this.state !== 'created') throw new ProviderError(`Config is read-only after start (tried to set "${path}").`)
    this._configs = setPath(this._configs, path, value)
    return this
  }

  get isRunning(): boolean {
    return this.state === 'running'
  }

  /** The providers that booted, in boot order (RFC 0001 §3: a topological sort of `dependsOn`). */
  get bootOrder(): readonly ProviderClass[] {
    return this.booted.map((p) => p.constructor as ProviderClass)
  }

  /** The providers given to `useProviders()`, in that order. */
  get providers(): readonly ProviderClass[] {
    return this.providerClasses
  }

  /** The providers to run, listed in `main.ts`. Order matters only where `dependsOn` doesn't decide. */
  useProviders(providers: readonly ProviderClass[]): this {
    if (this.state !== 'created') throw new ProviderError('useProviders() must be called before start().')
    this.providerClasses = [...providers]
    return this
  }

  /**
   * Register every provider, then boot them in dependency order. If a boot() throws, providers that already
   * booted are shut down in reverse order and the error is rethrown.
   */
  /**
   * Run every provider's `register()` without booting (no connections). The CLI does this to list commands and
   * to run those with `static boot = false`; `start()` does it if needed.
   */
  registerProviders(): this {
    if (this.state !== 'created') return this
    deepFreeze(this._configs)
    // dates validated with v.date().future() follow the app clock and time zone
    configureValidation({ today: () => this.resolve(Clock).today() })
    // the modules' providers after the app's own; one already listed is not added twice
    const listed = [...this.providerClasses]
    for (const P of fromModules(this.modules, 'providers')) if (!listed.includes(P)) listed.push(P)
    this.instances_ = sortProviders(listed).map((P) => new P(this) as ServiceProvider & ProviderHooks)
    this.registering = true
    try {
      for (const p of this.instances_) p.register?.()
    } finally {
      this.registering = false
    }
    this.state = 'registered'
    return this
  }
  private instances_: (ServiceProvider & ProviderHooks)[] = []

  async start(options: { signals?: boolean } = {}): Promise<this> {
    this.registerProviders()
    if (this.state !== 'registered') throw new ProviderError(`Cannot start an application that is ${this.state}.`)
    this.state = 'starting'
    for (const p of this.instances_) {
      try {
        await p.boot?.()
        this.booted.push(p)
      } catch (error) {
        const rollback = await this.shutdownBooted()
        this.state = 'stopped'
        throw new ProviderError(
          `${p.constructor.name}.boot() failed: ${error instanceof Error ? error.message : String(error)}${
            rollback.length ? ` (and ${rollback.length} provider(s) failed to shut down during rollback)` : ''
          }`,
          { cause: error },
        )
      }
    }
    this.state = 'running'
    if (options.signals) this.handleSignals()
    return this
  }

  /**
   * Shut providers down in reverse boot order. Safe to call twice: a call made while shutting down waits for the
   * same shutdown. Errors are collected, then thrown together.
   */
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping
    if (this.state === 'stopped' || this.state === 'created') return Promise.resolve()
    this.stopping = this.stop().finally(() => {
      this.stopping = undefined
    })
    return this.stopping
  }

  private async stop(): Promise<void> {
    if (this.state === 'registered') {
      this.state = 'stopped'
      await this.dispose()
      return
    }
    this.state = 'stopping'
    try {
      const errors = await this.shutdownBooted()
      await this.dispose()
      this.state = 'stopped'
      if (errors.length) throw new AggregateError(errors, `${errors.length} provider(s) failed to shut down`)
    } finally {
      // a repeated SIGTERM during the drain must join it, not kill the process (RFC 0001 §5). After a signal the
      // handlers stay until process.exit: with none left the OS default applies at once, even between two awaits
      if (this.signalHandler && !this.signalled) {
        process.off('SIGTERM', this.signalHandler)
        process.off('SIGINT', this.signalHandler)
        this.signalHandler = undefined
      }
    }
  }

  protected async shutdownBooted(): Promise<unknown[]> {
    const drained = await Promise.allSettled(this.booted.map(async (p) => p.drain?.()))
    const errors: unknown[] = drained.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    for (const p of [...this.booted].reverse()) {
      try {
        await p.shutdown?.()
      } catch (e) {
        errors.push(e)
      }
    }
    this.booted = []
    return errors
  }

  /** On SIGTERM/SIGINT: shut down, then exit (0 if clean, 1 otherwise). Kernels enable this. */
  handleSignals(): void {
    if (this.signalHandler) return
    this.signalHandler = () => {
      this.signalled = true
      this.shutdown().then(
        () => process.exit(0),
        (e) => {
          console.error(e)
          process.exit(1)
        },
      )
    }
    process.on('SIGTERM', this.signalHandler)
    process.on('SIGINT', this.signalHandler)
  }
}

/**
 * Topological order by `dependsOn`, keeping the listed order where dependencies don't decide (Kahn's algorithm).
 * Throws on duplicates, dependencies missing from the list, and cycles.
 */
export function sortProviders(providers: readonly ProviderClass[]): ProviderClass[] {
  const seen = new Set<ProviderClass>()
  for (const p of providers) {
    if (seen.has(p)) throw new ProviderError(`${p.name} is listed twice in the providers.`)
    seen.add(p)
  }
  for (const p of providers) {
    for (const d of dependenciesOf(p)) {
      if (!seen.has(d))
        throw new ProviderError(`${p.name} depends on ${d.name}, which is not in the provider list (main.ts).`)
    }
  }
  const order: ProviderClass[] = []
  const done = new Set<ProviderClass>()
  const remaining = [...providers]
  while (remaining.length) {
    const i = remaining.findIndex((p) => dependenciesOf(p).every((d) => done.has(d)))
    if (i === -1) throw new ProviderError(`Circular provider dependencies: ${describeCycle(remaining)}.`)
    const [next] = remaining.splice(i, 1) as [ProviderClass]
    order.push(next)
    done.add(next)
  }
  return order
}

function describeCycle(remaining: ProviderClass[]): string {
  const left = new Set(remaining)
  let current = remaining[0] as ProviderClass
  const path: ProviderClass[] = []
  while (!path.includes(current)) {
    path.push(current)
    current = dependenciesOf(current).find((d) => left.has(d)) ?? current
  }
  return [...path.slice(path.indexOf(current)), current].map((p) => p.name).join(' → ')
}
