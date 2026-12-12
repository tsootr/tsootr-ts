import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { Application, Clock, EventBus, FakeClock, Logger, v } from '@tsootr/core'
import { Database, DatabaseProvider, id, Migrator, Repository, sql, table, text } from '@tsootr/database'
import { HttpKernel, HttpProvider, json, type RouteRegistrar, Router, redirect } from '@tsootr/http'
import { session } from '@tsootr/http/middleware'
import { SQL } from 'bun'
import { AccountLocked, AuthProvider, authenticate, BreachedPasswords, Hash, Lockout, notBreached, users } from '../src'

const DATABASE_URL = process.env.DATABASE_URL

describe('notBreached()', () => {
  test('only the first 5 characters of the SHA-1 are sent; the padded answer is searched for the rest', async () => {
    const restore = BreachedPasswords.fake(['password123'])
    try {
      const schema = v.string().refineAsync(notBreached(), { message: 'validation.password_breached' })
      expect(await schema.parseAsync('a long and unusual passphrase')).toBe('a long and unusual passphrase')
      await expect(schema.parseAsync('password123')).rejects.toThrow()
      expect(await BreachedPasswords.count('password123')).toBe(1)
      expect(await notBreached({ threshold: 2 })('password123')).toBe(true)
    } finally {
      restore()
    }
  })

  test('fails open: the API down means the password is accepted', async () => {
    const restore = BreachedPasswords.fake(['password123'], { unavailable: true })
    const warn = spyOn(console, 'warn').mockImplementation(() => {}) // outside a request it warns on the console
    try {
      expect(await BreachedPasswords.count('password123')).toBeUndefined()
      expect(await notBreached()('password123')).toBe(true)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      restore()
    }
  })

  test('the real range request: 5 hex characters, padding asked for', async () => {
    const calls: { url: string; headers: Headers }[] = []
    const original = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) })
      // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
      return new Response('1E4C9B93F3F0682250B6CF8331B7EE68FD8:10434004\r\n0000000000000000000000000000000000A:0')
    }) as typeof fetch
    try {
      expect(await BreachedPasswords.count('password')).toBe(10_434_004)
    } finally {
      globalThis.fetch = original
    }
    expect(calls[0]?.url).toBe('https://api.pwnedpasswords.com/range/5BAA6')
    expect(calls[0]?.headers.get('add-padding')).toBe('true')
  })
})

const people = table('people', { id: id(), name: text(), email: text(), passwordHash: text() })
class PersonRepository extends Repository(people) {}
const staff = table('staff', { id: id(), name: text(), email: text(), passwordHash: text() })
class StaffRepository extends Repository(staff) {}

const login = (r: RouteRegistrar) => {
  r.post('/login', async (ctx) => {
    const body = await ctx.request.body()
    const user = await ctx.auth.attempt(String(body.email ?? ''), String(body.password ?? ''))
    return user ? redirect().to('/dashboard') : json({ error: 'credentials' }, { status: 422 })
  })
}

describe.skipIf(!DATABASE_URL)('account lockout (auth.lockout)', () => {
  const name = `tsootr_security_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  const clock = new FakeClock('UTC', '2027-03-01T08:00:00Z')
  let app: Application
  let kernel: HttpKernel
  const locked: string[] = []

  beforeAll(async () => {
    await admin.unsafe(`create database "${name}"`)
    app = new Application({
      root: '/nonexistent-tsootr-test-root',
      configs: {
        app: { name: 'Shop', url: 'https://example.test', key: 'k'.repeat(32), env: 'test' },
        database: { url: Object.assign(new URL(base), { pathname: `/${name}` }).toString() },
        auth: {
          users: { person: { repository: PersonRepository }, staff: { repository: StaffRepository } },
          passwords: { memoryCost: 4096, timeCost: 1 },
          throttle: '100/min', // lockout, not the throttle, is under test
          lockout: { attempts: 3, decay: '15m' },
        },
      },
    }).useProviders([HttpProvider, DatabaseProvider, AuthProvider])
    app.singleton(Logger, () => Logger.null()).instance(Clock, clock)
    await app.start()
    const db = app.resolve(Database)
    for (const t of ['people', 'staff'])
      await db.exec(
        sql`create table ${sql.ident(t)} (id uuid primary key, name text not null, email text not null, password_hash text not null)`,
      )
    await new Migrator(db, {
      packageMigrations: [{ dir: join(import.meta.dir, '../migrations'), module: 'auth' }],
    }).migrate()
    const hash = await app.resolve(Hash).make('correct horse')
    await app.resolve(PersonRepository).create({ name: 'Ada', email: 'ada@example.test', passwordHash: hash })
    await app.resolve(StaffRepository).create({ name: 'Ada', email: 'ada@example.test', passwordHash: hash })
    app.resolve(EventBus).on(AccountLocked, ({ kind, email }) => void locked.push(`${kind}:${email}`))
    app.resolve(Router).load((r) => {
      r.group({ domain: 'www.example.test', middleware: [session(), authenticate(), users('person')] }, login)
      r.group({ domain: 'admin.example.test', middleware: [session(), authenticate(), users('staff')] }, login)
    })
    kernel = app.resolve(HttpKernel).compile()
  })
  afterAll(async () => {
    await app?.shutdown()
    await admin.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.close()
  })

  const attempt = (host: string, email: string, password: string) =>
    kernel.handle(
      new Request(`http://${host}/login`, {
        method: 'POST',
        headers: { accept: 'application/json' },
        body: new URLSearchParams({ email, password }),
      }),
      { ip: '203.0.113.7' },
    )

  test('locks after 3 failed passwords, even with the right one; per kind; AccountLocked; unlock', async () => {
    for (let i = 0; i < 3; i++)
      expect((await attempt('admin.example.test', 'ada@example.test', 'nope')).status).toBe(422)
    expect(locked).toEqual(['staff:ada@example.test'])
    const refused = await attempt('admin.example.test', 'Ada@Example.test', 'correct horse')
    expect(refused.status).toBe(423)
    const problem = (await refused.json()) as { code: string; params: { retryAfter: number } }
    expect(problem.code).toBe('auth.account_locked')
    expect(problem.params.retryAfter).toBe(900)
    // the same email as another kind of user is not locked
    expect((await attempt('www.example.test', 'ada@example.test', 'correct horse')).status).toBe(303)

    // unknown emails lock the same way (no difference to tell which accounts exist)
    for (let i = 0; i < 3; i++)
      expect((await attempt('admin.example.test', 'nobody@example.test', 'x')).status).toBe(422)
    expect((await attempt('admin.example.test', 'nobody@example.test', 'x')).status).toBe(423)

    await app.resolve(Lockout).unlock('ada@example.test', 'staff')
    expect((await attempt('admin.example.test', 'ada@example.test', 'correct horse')).status).toBe(303)
  })

  test('a successful login resets the count; the lock ends after the decay', async () => {
    for (let i = 0; i < 2; i++) expect((await attempt('www.example.test', 'ada@example.test', 'nope')).status).toBe(422)
    expect((await attempt('www.example.test', 'ada@example.test', 'correct horse')).status).toBe(303)
    for (let i = 0; i < 2; i++) expect((await attempt('www.example.test', 'ada@example.test', 'nope')).status).toBe(422)
    // not locked: the count restarted after the login
    expect((await attempt('www.example.test', 'ada@example.test', 'correct horse')).status).toBe(303)

    const lockout = app.resolve(Lockout)
    for (let i = 0; i < 3; i++) await lockout.failed('bo@example.test', { kind: 'person' })
    expect(await lockout.lockedUntil('bo@example.test', 'person')).toEqual(new Date('2027-03-01T08:15:00Z'))
    clock.advance('16m')
    expect(await lockout.lockedUntil('bo@example.test', 'person')).toBeUndefined()
  })
})
