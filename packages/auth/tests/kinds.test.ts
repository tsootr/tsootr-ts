import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type AuthUser, EventBus, TsootrError } from '@tsootr/core'
import { id, Repository, sql, table, text } from '@tsootr/database'
import { type HttpContext, json, type RouteRegistrar, redirect } from '@tsootr/http'
import { session } from '@tsootr/http/middleware'
import { auth, authenticate, guest, Hash, LoginSucceeded, Tokens, TwoFactor, totpCode, users } from '../src'
import { kindsOf } from '../src/config'
import { authApp, browser, DATABASE_URL, UserRepository } from './support'

// a travel site: customers (the `users` table of support.ts), tour operators and platform staff, each signing in on
// their own subdomain
const operators = table('operators', { id: id(), name: text(), email: text(), passwordHash: text() })
class OperatorRepository extends Repository(operators) {}
const staff = table('staff', { id: id(), name: text(), email: text(), passwordHash: text() })
class StaffRepository extends Repository(staff) {}

// declared for the whole package's tests: each kind extends the AuthUser of support.ts, so the other tests, written
// for one kind, still type-check (the operators and staff rows have no `role`; only the types matter here)
type Operator = AuthUser & { email: string }
type Staff = AuthUser & { staff: true }
declare module '@tsootr/core' {
  interface AuthUsers {
    customer: AuthUser
    operator: Operator
    staff: Staff
  }
}
const assertType = <_T extends true>() => {}
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

const field = async (ctx: HttpContext, key: string) => String((await ctx.request.body())[key] ?? '')

/** The same pages on each subdomain, for its kind of user. */
const site = (r: RouteRegistrar) => {
  r.post('/login', async (ctx) => {
    const user = await ctx.auth.attempt(await field(ctx, 'email'), await field(ctx, 'password'))
    return user ? redirect().to('/dashboard') : json({ error: 'credentials' }, { status: 422 })
  })
  r.get('/login', () => 'login page').middleware(guest())
  r.post('/logout', async (ctx) => {
    await ctx.auth.logout()
    return redirect().to('/')
  })
  r.get('/dashboard', (ctx) => ({ kind: ctx.auth.kind, name: ctx.auth.user().name, guard: ctx.auth.guard })).middleware(
    auth(),
  )
  r.get('/staff-only', (ctx) => ({ name: ctx.auth.user('staff').name }))
}

const routes = (r: RouteRegistrar) => {
  const web = [session(), authenticate()]
  r.group({ domain: 'www.example.test', middleware: [...web, users('customer')] }, site)
  r.group({ domain: 'partners.example.test', middleware: [...web, users('operator')] }, site)
  r.group({ domain: 'admin.example.test', middleware: [...web, users('staff')] }, site)
  // one API host for everyone: the token says who
  r.get('/api/me', (ctx) => ({ kind: ctx.auth.kind, name: ctx.auth.user().name })).middleware(
    authenticate(),
    auth('token'),
  )
  r.get('/api/partner/me', (ctx) => ({ name: ctx.auth.user('operator').name })).middleware(
    authenticate(),
    users('operator'),
    auth('token'),
  )
}

const www = (path: string) => `http://www.example.test${path}`
const partners = (path: string) => `http://partners.example.test${path}`
const admin = (path: string) => `http://admin.example.test${path}`

describe.skipIf(!DATABASE_URL)('several kinds of users, against PostgreSQL', () => {
  let t: Awaited<ReturnType<typeof authApp>>
  const events: string[] = []
  const password = (plain: string) => t.app.resolve(Hash).make(plain)

  beforeAll(async () => {
    t = await authApp(routes, [], {
      auth: {
        users: {
          customer: { repository: UserRepository },
          operator: { repository: () => Promise.resolve(OperatorRepository), home: '/dashboard' },
          staff: { repository: StaffRepository },
        },
        passwords: { memoryCost: 4096, timeCost: 1 },
      },
    })
    for (const name of ['operators', 'staff'])
      await t.db.exec(sql`create table ${sql.ident(name)} (id uuid primary key, name text not null,
        email text not null unique, password_hash text not null)`)
    t.app.resolve(EventBus).on(LoginSucceeded, ({ kind, userId }) => void events.push(`${kind}:${userId}`))
  })
  afterAll(() => t?.drop())

  test('each subdomain signs in from its own table, even for an email found in two', async () => {
    const sam = await t
      .users()
      .create({ name: 'Sam (customer)', email: 'sam@x.test', passwordHash: await password('beach') })
    const op = await t.app
      .resolve(OperatorRepository)
      .create({ name: 'Sam (operator)', email: 'sam@x.test', passwordHash: await password('safari') })
    const b = browser(t.call)
    expect((await b.post(www('/login'), { email: 'sam@x.test', password: 'safari' })).status).toBe(422)
    expect((await b.post(www('/login'), { email: 'sam@x.test', password: 'beach' })).headers.get('location')).toBe(
      '/dashboard',
    )
    expect(
      (await b.post(partners('/login'), { email: 'sam@x.test', password: 'safari' })).headers.get('location'),
    ).toBe('/dashboard')
    expect(events.slice(-2)).toEqual([`customer:${sam.id}`, `operator:${op.id}`])
    const json = async (url: string) => (await b.get(url, 'application/json')).json()
    expect(await json(www('/dashboard'))).toEqual({ kind: 'customer', name: 'Sam (customer)', guard: 'web' })
    expect(await json(partners('/dashboard'))).toEqual({ kind: 'operator', name: 'Sam (operator)', guard: 'web' })
  })

  test('a sign-in is for one kind: a shared session cookie never signs a customer in as staff', async () => {
    // browser() sends every cookie to every host, as a session cookie shared across subdomains would be
    await t.users().create({ name: 'Ana', email: 'ana@x.test', passwordHash: await password('pw-ana') })
    await t.app
      .resolve(StaffRepository)
      .create({ name: 'Ana (staff)', email: 'ana@x.test', passwordHash: await password('pw-staff') })
    const b = browser(t.call)
    await b.post(www('/login'), { email: 'ana@x.test', password: 'pw-ana' })
    expect((await b.get(admin('/dashboard'), 'application/json')).status).toBe(401)
    expect((await b.get(admin('/dashboard'))).headers.get('location')).toBe('/login')
    await b.post(admin('/login'), { email: 'ana@x.test', password: 'pw-staff' })
    expect((await b.get(admin('/staff-only'), 'application/json')).status).toBe(200)
    expect((await b.get(www('/staff-only'), 'application/json')).status).toBe(401) // a customer there
    // signing out of one kind keeps the other
    await b.post(admin('/logout'), {})
    expect((await b.get(admin('/dashboard'), 'application/json')).status).toBe(401)
    expect((await b.get(www('/dashboard'), 'application/json')).status).toBe(200)
    // guest() sends a signed-in user to the kind's home
    await b.post(partners('/login'), { email: 'sam@x.test', password: 'safari' })
    expect((await b.get(partners('/login'))).headers.get('location')).toBe('/dashboard')
  })

  test("tokens carry their kind: one kind's token is a guest on another kind's routes", async () => {
    const op = await t.app.resolve(OperatorRepository).findByOrFail({ email: 'sam@x.test' })
    const customer = await t.users().findByOrFail({ email: 'sam@x.test' })
    const tokens = t.app.resolve(Tokens)
    const { plainText: opToken } = await tokens.for('operator').create(op, { name: 'cli' })
    const { plainText: customerToken } = await tokens.for('customer').create(customer, { name: 'app' })
    const get = (url: string, token: string) => t.call(url, { headers: { authorization: `Bearer ${token}` } })
    expect(await (await get('/api/me', opToken)).json()).toEqual({ kind: 'operator', name: 'Sam (operator)' })
    expect(await (await get('/api/me', customerToken)).json()).toEqual({ kind: 'customer', name: 'Sam (customer)' })
    expect(await (await get('/api/partner/me', opToken)).json()).toEqual({ name: 'Sam (operator)' })
    expect((await get('/api/partner/me', customerToken)).status).toBe(401)
    expect((await tokens.for('operator').list(op)).map((x) => x.userKind)).toEqual(['operator'])
    // with several kinds, the kind must be chosen
    expect(() => tokens.list(op)).toThrow(/choose one with \.for\('<kind>'\)/)
    expect(() => tokens.for('pilot')).toThrow(/"pilot" is not a kind of user/)
  })

  test('two-factor settings of two kinds stay apart, even for the same id', async () => {
    const same = { id: Bun.randomUUIDv7() }
    const twoFactor = t.app.resolve(TwoFactor)
    const { secret } = await twoFactor.for('customer').enable(same, 'a@x.test')
    await twoFactor.for('operator').enable(same, 'a@x.test')
    expect(await twoFactor.for('customer').confirm(same, totpCode(secret, t.clock.now()))).toHaveLength(8)
    expect(await twoFactor.for('customer').enabled(same)).toBe(true)
    expect(await twoFactor.for('operator').enabled(same)).toBe(false)
  })

  test('failed sign-ins are throttled per kind', async () => {
    const b = browser(t.call)
    for (let i = 0; i < 5; i++)
      expect((await b.post(www('/login'), { email: 'sam@x.test', password: 'x' })).status).toBe(422)
    expect((await b.post(www('/login'), { email: 'sam@x.test', password: 'x' })).status).toBe(429)
    expect((await b.post(partners('/login'), { email: 'sam@x.test', password: 'x' })).status).toBe(422)
  })

  test('types: user(kind) is that kind; ctx.user is any of them', () => {
    const typed = (ctx: HttpContext) => ctx.auth.user('operator')
    assertType<Equal<ReturnType<typeof typed>, Operator>>()
    assertType<Equal<NonNullable<HttpContext['user']>, AuthUser | Operator | Staff>>()
  })
})

describe('kind names', () => {
  const repository = UserRepository
  test('web and token name guards, so they cannot be kinds', () => {
    expect(() => kindsOf({ users: { web: { repository } } })).toThrow(/cannot be named "web"/)
    expect(() => kindsOf({ users: { token: { repository } } })).toThrow(TsootrError)
    expect(() => kindsOf({ users: { 'Tour-Operator': { repository } } })).toThrow(/not a valid kind name/)
    expect(() => kindsOf({ users: {} })).toThrow(/lists no kind/)
  })
  test('one repository is one kind, named user, with the top-level settings', () => {
    expect(kindsOf({ users: repository, home: '/home' })).toEqual({
      user: { repository, fields: undefined, loginRoute: undefined, home: '/home' },
    })
  })
})
