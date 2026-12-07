import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type Application,
  Cache,
  Clock,
  createContext,
  FakeClock,
  Lock,
  MemoryCache,
  MemoryLock,
  MemoryRateLimiter,
  MemorySessionStore,
  RateLimiter,
  type Resolved,
  SessionStore,
  type SignedInUser,
  type Token,
} from '@tsootr/core'
import { runInContext, setTestContext } from '@tsootr/core/internal'
import { installFake, type TestFakes } from './fakes'
import {
  type AuthModule,
  type Database,
  type DatabaseModule,
  type HttpModule,
  type JobContext,
  type JobDefinition,
  maybePeer,
  peer,
  type QueueModule,
  type ScheduleRun,
} from './peers'
import { CookieJar, type Handler, PendingRequest, readSession, SESSION_KEY, sessionKey, testSession } from './request'

export type TestAppOptions = {
  /** Build the app. Default: `createApp()` from the nearest `main.ts` above the current folder (RFC 0002). */
  create?: () => Application | Promise<Application>
  /** Config overrides by dotted path, applied before the app starts: `{ 'mail.from': 'test@acme.test' }`. */
  config?: Record<string, unknown>
  /** Fakes installed for every test, as `t.<name>`: `events`, `queue`, `mail`, `notify`, `storage`. */
  fakes?: readonly (keyof TestFakes)[]
  /**
   * Database isolation per test. `'transaction'` (default): each test runs in a transaction rolled back after it.
   * `'truncate'`: real commits, every table emptied after each test (for locks, `SKIP LOCKED`, after-commit
   * work across connections). `false`: nothing.
   */
  database?: 'transaction' | 'truncate' | false
  /** Run the migrations once before the file's tests. Default true when a database is configured. */
  migrate?: boolean
  /** The host requests are sent to. Default: the host of `app.url`, else `localhost`. */
  host?: string
}

/** What `testApp()` returns: the app, requests without a port, the database, the clock and the fakes. */
export type TestApp = {
  readonly app: Application
  /** This test's clock, swapped in for `Clock`: `t.clock.advance('2h')`. */
  readonly clock: FakeClock
  resolve<K extends Token>(token: K): Resolved<K>
  /** Replace a binding for this test only. */
  swap<T>(token: Token<T>, value: T): void
  get(path: string): PendingRequest
  post(path: string): PendingRequest
  put(path: string): PendingRequest
  patch(path: string): PendingRequest
  delete(path: string): PendingRequest
  /** Run something before each request of this test. */
  beforeRequest(hook: (r: PendingRequest) => void | Promise<void>): void
  /**
   * The requests of this test run signed in as `user`, through the session (needs @tsootr/auth). With several kinds
   * of users, say which: `actingAs(operator, { kind: 'operator' })`.
   */
  actingAs(user: { id: unknown }, options?: { kind?: string }): void
  /**
   * Who the session says is signed in after the last request (needs @tsootr/auth). With several kinds of users, pass
   * the kind; without it, the user when only one kind is signed in.
   */
  readonly auth: { check(kind?: string): boolean; user(kind?: string): SignedInUser | null }
  /** An API token for `user` (needs @tsootr/auth): `t.get('/api/x').withToken(plainText)`. `kind` with several kinds. */
  createToken(
    user: object,
    options?: { abilities?: string[]; name?: string; expiresIn?: string | number; kind?: string },
  ): Promise<{ plainText: string }>
  readonly db: {
    /** Rows of `table` matching `where` (camelCase keys for snake_case columns; values or operators like `lte()`). */
    count(table: string, where?: Record<string, unknown>): Promise<number>
    find(table: string, id: unknown): Promise<Record<string, unknown> | null>
  }
  /** Run what the schedule has due at the clock's time (needs @tsootr/queue). */
  runSchedule(): Promise<ScheduleRun[]>
  /**
   * Run a job now, in this process, as a worker would: the payload is checked against the job's schema and goes
   * through JSON. Errors are thrown, not retried (needs @tsootr/queue).
   */
  runJob<P>(job: JobDefinition<P>, ...payload: P extends undefined ? [] : [P]): Promise<unknown>
  assertDatabaseHas(table: string, where: Record<string, unknown>): Promise<void>
  assertDatabaseMissing(table: string, where: Record<string, unknown>): Promise<void>
}

/**
 * Set up the app for one test file: built, migrated and started once, then isolated per test (database
 * transaction, cookies, clock, in-memory stores, fakes, swaps). Call it at the top of the file:
 *
 * ```ts
 * const t = testApp({ fakes: ['mail'] })
 *
 * test('reminders are sent', async () => {
 *   await t.post('/invoices/42/remind').actingAs(owner).assertRedirect()
 *   t.mail.assertSent(invoiceReminder)
 * })
 * ```
 */
export function testApp<const F extends readonly (keyof TestFakes)[] = []>(
  options: TestAppOptions & { fakes?: F } = {},
): TestApp & Pick<TestFakes, F[number]> {
  let app: Application | undefined
  let db: Database | undefined
  let dbModule: DatabaseModule | undefined
  let handle: Handler | undefined
  let pin: { release(): Promise<void> } | undefined
  let clock = new FakeClock()
  /** Who is signed in, by kind of user. */
  let signedIn = new Map<string, SignedInUser>()
  const jar = new CookieJar()
  const before: ((r: PendingRequest) => void | Promise<void>)[] = []
  const fakes: Partial<TestFakes> = {}

  const signedInAs = (kind?: string): SignedInUser | null => {
    if (kind !== undefined) return signedIn.get(kind) ?? null
    return signedIn.size === 1 ? ([...signedIn.values()][0] ?? null) : null
  }

  const need = (): Application => {
    if (!app)
      throw new Error('testApp(): the app is not started yet (use it inside test(), beforeEach() or afterEach())')
    return app
  }

  /** After each request: who is signed in now, read from the session as the auth guard reads it. */
  const after = [
    async () => {
      const a = need()
      const data = (await readSession(a, jar)) ?? {}
      signedIn = new Map()
      for (const [key, id] of Object.entries(data)) {
        if (key !== SESSION_KEY && !key.startsWith(`${SESSION_KEY}:`)) continue
        if (id === undefined || id === null) continue
        const kind = key === SESSION_KEY ? undefined : key.slice(SESSION_KEY.length + 1)
        const { userSource } = await peer<AuthModule>('@tsootr/auth')
        const user = (await (await userSource(a, kind)).find(id)) as SignedInUser | null
        if (user) signedIn.set(kind ?? 'user', user)
      }
    },
  ]

  beforeAll(async () => {
    app = options.create ? await options.create() : await defaultApp()
    for (const [path, value] of Object.entries(options.config ?? {})) app.setConfig(path, value)
    await app.start()
    dbModule = await maybePeer<DatabaseModule>('@tsootr/database')
    if (dbModule && app.has(dbModule.Database) && app.config('database.url')) db = app.resolve(dbModule.Database)
    if (db && dbModule && options.migrate !== false)
      await new dbModule.Migrator(db, { sources: dbModule.moduleMigrations(app.rootDir), env: 'test' }).migrate()
    const http = await maybePeer<HttpModule>('@tsootr/http')
    if (http && app.has(http.HttpKernel)) {
      const kernel = app.resolve(http.HttpKernel)
      handle = (req) => kernel.handle(req, { ip: '127.0.0.1' })
    }
  })

  beforeEach(async () => {
    const a = need()
    jar.clear()
    before.length = 0
    signedIn = new Map()
    clock = new FakeClock(a.config<string | undefined>('app.timezone') ?? 'UTC')
    a.swap(Clock, clock)
    // in-memory stores start empty in each test; Postgres ones are reset with the database, Redis ones left alone
    for (const [contract, Memory] of MEMORY_DRIVERS)
      if (a.resolve(contract as Token<unknown>) instanceof Memory) a.swap(contract as Token<unknown>, new Memory())
    for (const name of options.fakes ?? []) Object.assign(fakes, { [name]: await installFake(a, name) })
    if (db && (options.database ?? 'transaction') === 'transaction') pin = await db.pin()
    // the test body runs as a unit of work: factories, `afterCommit` and framework plumbing find this app
    setTestContext({ app: a, scope: a.createScope() })
  })

  afterEach(async () => {
    setTestContext(undefined)
    await pin?.release()
    pin = undefined
    if (db && dbModule && options.database === 'truncate') await truncateAll(db, dbModule)
    app?.restoreSwaps()
    for (const k of Object.keys(fakes)) delete fakes[k as keyof TestFakes]
  })

  afterAll(async () => {
    await app?.shutdown()
  })

  const request = (method: string) => (path: string) => {
    const a = need()
    if (!handle) throw new Error('testApp(): requests need @tsootr/http and its HttpProvider')
    const host = options.host ?? hostOf(a.config<string | undefined>('app.url'))
    return new PendingRequest(method, path, { app: a, jar, handle, host, before, after })
  }

  const database = () => {
    if (!db || !dbModule) throw new Error('testApp(): no database configured (DATABASE_URL)')
    return { db, sql: dbModule.sql, Op: dbModule.Op }
  }
  const where = (conditions: Record<string, unknown>) => {
    const { sql, Op } = database()
    const parts = Object.entries(conditions).map(([key, value]) => {
      const column = sql.ident(key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`))
      if (value === null) return sql`${column} is null`
      // cast: with @tsootr/database missing, `Op` is `any` and `instanceof` would narrow to `{}`
      if (value instanceof Op) return (value as DatabaseModule['Op']['prototype']).render(column)
      return sql`${column} = ${value}`
    })
    return parts.length ? sql` where ${sql.join(parts, sql` and `)}` : sql``
  }

  const api: TestApp = {
    get app() {
      return need()
    },
    get clock() {
      return clock
    },
    resolve: <K extends Token>(token: K) => need().resolve(token) as Resolved<K>,
    swap: (token, value) => {
      need().swap(token, value)
    },
    get: request('GET'),
    post: request('POST'),
    put: request('PUT'),
    patch: request('PATCH'),
    delete: request('DELETE'),
    beforeRequest: (hook) => {
      before.push(hook)
    },
    actingAs: (user, { kind } = {}) => {
      before.push(async () => {
        await (await testSession(need(), jar)).write({ [sessionKey(kind)]: String(user.id) })
      })
    },
    auth: {
      check: (kind) => signedInAs(kind) !== null,
      user: (kind) => signedInAs(kind),
    },
    async createToken(user, { name = 'test', abilities, expiresIn, kind } = {}) {
      const { Tokens } = await peer<AuthModule>('@tsootr/auth')
      const all: InstanceType<AuthModule['Tokens']> = need().resolve(Tokens)
      const tokens = kind === undefined ? all : all.for(kind)
      const { plainText } = await tokens.create(user, { name, abilities, expiresIn })
      return { plainText }
    },
    async runSchedule() {
      const a = need()
      const { Scheduler } = await peer<QueueModule>('@tsootr/queue')
      // typed through the module: `any`, not `unknown`, in an app without @tsootr/queue (src/peers.ts)
      const scheduler: InstanceType<QueueModule['Scheduler']> = a.resolve(Scheduler)
      return scheduler.runDue(clock.now())
    },
    async runJob<P>(job: JobDefinition<P>, ...[payload]: P extends undefined ? [] : [P]) {
      const a = need()
      const { Queue } = await peer<QueueModule>('@tsootr/queue')
      const queue: InstanceType<QueueModule['Queue']> = a.resolve(Queue)
      const envelope = queue.envelope(job, payload as P)
      const ctx = Object.assign(createContext(a, { kind: 'job' }), { job: envelope }) as JobContext
      return runInContext({ app: a, scope: ctx.scope }, () => job.handle(ctx, envelope.payload as P))
    },
    db: {
      async count(table, conditions = {}) {
        const { db, sql } = database()
        return Number(await db.value(sql`select count(*)::int from ${sql.ident(table)}${where(conditions)}`))
      },
      async find(table, id) {
        const { db, sql } = database()
        return (await db.maybeOne(sql`select * from ${sql.ident(table)} where id = ${id}`)) ?? null
      },
    },
    async assertDatabaseHas(table, conditions) {
      expect(await api.db.count(table, conditions), `no row in ${table} matching ${show(conditions)}`).toBeGreaterThan(
        0,
      )
    },
    async assertDatabaseMissing(table, conditions) {
      expect(await api.db.count(table, conditions), `a row in ${table} matches ${show(conditions)}`).toBe(0)
    },
  }
  // `t.mail`, `t.queue`…: the fakes of the running test
  return new Proxy(api, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key in fakes) return fakes[key as keyof TestFakes]
      return Reflect.get(target, key, receiver)
    },
  }) as TestApp & Pick<TestFakes, F[number]>
}

const MEMORY_DRIVERS = [
  [Cache, MemoryCache],
  [Lock, MemoryLock],
  [RateLimiter, MemoryRateLimiter],
  [SessionStore, MemorySessionStore],
] as const

/** Empty every table but the migrations ledger, sequences included. */
async function truncateAll(db: Database, { sql }: DatabaseModule): Promise<void> {
  const tables = await db.many<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = current_schema() and tablename <> 'tsootr_migrations'`,
  )
  if (tables.length)
    await db.exec(
      sql`truncate table ${sql.join(
        tables.map((t: { name: string }) => sql.ident(t.name)),
        sql`, `,
      )} restart identity cascade`,
    )
}

const show = (value: unknown) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v))
const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : 'localhost'
  } catch {
    return 'localhost'
  }
}

/** The app of the nearest `main.ts` (RFC 0002): its `createApp()` export, or its default export. */
async function defaultApp(): Promise<Application> {
  let dir = process.cwd()
  while (!existsSync(join(dir, 'main.ts'))) {
    const parent = dirname(dir)
    if (parent === dir) throw new Error('testApp(): no main.ts above the current folder; pass testApp({ create })')
    dir = parent
  }
  const mod = (await import(join(dir, 'main.ts'))) as {
    createApp?: () => Application | Promise<Application>
    default?: () => Application | Promise<Application>
  }
  const create = mod.createApp ?? mod.default
  if (typeof create !== 'function') throw new Error(`testApp(): ${dir}/main.ts must export createApp()`)
  return create()
}
