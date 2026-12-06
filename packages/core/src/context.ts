import { AsyncLocalStorage } from 'node:async_hooks'
import type { Application } from './application'
import type { Container } from './container'
import { TsootrError } from './errors'
import { Translator } from './i18n'
import { Logger } from './logger'
import type { Resolved, Token } from './token'

/** What a unit of work is (RFC 0001 §6). `test` is for contexts made by the test kit. */
export type ContextKind = 'http' | 'job' | 'schedule' | 'command' | 'test'

/**
 * One unit of work: a request, a job, a scheduled task or a command (RFC 0001 §6). Kernels create it and pass it
 * explicitly to handlers, jobs and commands; app code never reaches for a global instead.
 *
 * ```ts
 * export async function showInvoice(ctx: HttpContext) {
 *   const invoice = await ctx.get(InvoiceRepository).find(ctx.params.id)
 *   return ctx.json({ invoice, title: ctx.t('invoices.title') })
 * }
 * ```
 */
export interface Context {
  /** Unique id of the unit of work (UUIDv7); also the request id in logs and responses. */
  readonly id: string
  readonly kind: ContextKind
  readonly app: Application
  /** The container scope of this unit of work: scoped bindings live here and are disposed at its end. */
  readonly scope: Container
  /** Aborted on deadline, client disconnect or shutdown. */
  readonly signal: AbortSignal
  /** Logger bound to `id` and `kind`. */
  readonly log: Logger
  /** The negotiated locale (RFC 0011); the default locale until something sets it. */
  locale: string
  /** Resolve from this context's scope. */
  get<K extends Token>(token: K): Resolved<K>
  /** Translate in this context's locale: `ctx.t('invoices.due', { days: 3 })`. A missing key returns the key. */
  t(key: string, params?: Record<string, unknown>): string
}

/**
 * Build a context for a unit of work (kernels and the test kit). The scope is created here; dispose it with
 * `ctx.scope.dispose()` when the work ends.
 */
export function createContext(
  app: Application,
  options: { kind: ContextKind; id?: string; signal?: AbortSignal; locale?: string; log?: Logger },
): Context {
  const scope = app.createScope()
  const id = options.id ?? Bun.randomUUIDv7()
  const translator = () => app.resolve(Translator)
  return {
    id,
    kind: options.kind,
    app,
    scope,
    signal: options.signal ?? new AbortController().signal,
    log: options.log ?? app.resolve(Logger).child({ contextId: id, kind: options.kind }),
    locale: options.locale ?? translator().defaultLocale,
    get: <K extends Token>(token: K) => scope.resolve(token) as Resolved<K>,
    t(key, params = {}) {
      return translator().translate(key, params, this.locale) ?? key
    },
  }
}

// ── internal: the ambient store (exported from '@tsootr/core/internal', not for app code) ────────────────────

/**
 * What the framework keeps ambiently for the unit of work being run, so its own plumbing (the transaction of
 * `@tsootr/database`, log and trace correlation) can follow async calls. RFC 0001 allows this internally; the public
 * API takes a `Context` explicitly. Packages add fields (requestId, locale, tx, userId, …).
 */
export interface Ambient {
  app: Application
  scope: Container
  [key: string]: unknown
}

const storage = new AsyncLocalStorage<Ambient>()

/** The transaction hook `@tsootr/database` puts in the ambient store while a transaction is open. */
export interface TransactionHooks {
  afterCommit(fn: () => unknown): void
}

/** Run `fn` with an ambient store (kernels do this per unit of work; tests per test). */
export function runInContext<T>(ambient: Ambient, fn: () => T): T {
  return storage.run(ambient, fn)
}

/**
 * Used when no unit of work is running. Only the test kit sets it, for one test at a time: `bun test` runs hooks and
 * test bodies in separate async chains, so `AsyncLocalStorage.enterWith()` in a `beforeEach` never reaches the test.
 */
let testAmbient: Ambient | undefined

/** Set (or clear, with `undefined`) the store used outside any unit of work. The test kit's per-test context. */
export function setTestContext(ambient: Ambient | undefined): void {
  testAmbient = ambient
}

/** The ambient store of the current unit of work (or the test kit's), or undefined outside any. */
export function currentContext(): Ambient | undefined {
  return storage.getStore() ?? testAmbient
}

/** The app of the current unit of work. Internal plumbing only: app code receives `ctx.app`. */
export function currentApp(): Application {
  const app = currentContext()?.app
  if (!app)
    throw new TsootrError(
      'app.no_context',
      'No unit of work is running. Pass the Context (or the Application) explicitly instead.',
    )
  return app
}

/**
 * Run `fn` once the current database transaction commits (and never if it rolls back). Outside a transaction it
 * runs soon after the current task, never synchronously, so callers see the same ordering either way.
 * Job dispatch (RFC 0006 §4) and queued listeners use this.
 */
export function afterCommit(fn: () => unknown): void {
  const tx = storage.getStore()?.tx as TransactionHooks | undefined
  if (tx && typeof tx.afterCommit === 'function') tx.afterCommit(fn)
  else setTimeout(() => void fn(), 0)
}
