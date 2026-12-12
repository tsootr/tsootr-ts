import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { id, Repository, sql, table, text } from '@tsootr/database'
import { type RouteRegistrar, redirect } from '@tsootr/http'
import { session } from '@tsootr/http/middleware'
import { auth, authenticate, isLocalPath, SignInLinkError, SignInLinks, users } from '../src'
import { authApp, browser, DATABASE_URL, UserRepository } from './support'

/** The link's page; `kind` when the app has several kinds of users. */
const routes = (r: RouteRegistrar, kind?: string) => {
  r.group({ middleware: [session(), authenticate()] }, (r) => {
    r.get('/login/link/:token', async (ctx) => {
      try {
        const links = kind ? ctx.get(SignInLinks).for(kind) : ctx.get(SignInLinks)
        const { user, redirectTo } = await links.consume(ctx.params.token as string)
        await ctx.auth.login(user)
        return redirect().to(redirectTo)
      } catch (error) {
        if (error instanceof SignInLinkError) return { refused: error.reason, code: error.code }
        throw error
      }
    })
    r.get('/me', (ctx) => ({ name: ctx.auth.user().name })).middleware(auth())
  })
}

test('isLocalPath: paths on this site only', () => {
  expect(isLocalPath('/bookings?x=1')).toBe(true)
  for (const p of ['//evil.example', 'https://evil.example', '/\\evil.example', 'bookings', ''])
    expect(isLocalPath(p)).toBe(false)
})

describe.skipIf(!DATABASE_URL)('sign-in links, against PostgreSQL', () => {
  let t: Awaited<ReturnType<typeof authApp>>
  beforeAll(async () => {
    t = await authApp((r) => routes(r))
  })
  afterAll(() => t?.drop())

  test('signs in once, then "used"; expired; tampered; redirects stay local', async () => {
    const ada = await t.users().create({ name: 'Ada', email: 'ada@example.test' })
    const links = t.app.resolve(SignInLinks)
    const { token, expiresAt } = links.create(ada, { redirect: '/bookings' })
    expect(expiresAt.toISOString()).toBe('2027-03-01T08:30:00.000Z') // 30 minutes by default

    const b = browser(t.call)
    expect((await b.get(`/login/link/${token}`)).headers.get('location')).toBe('/bookings')
    expect(await (await b.get('/me', 'application/json')).json()).toEqual({ name: 'Ada' })
    expect(await (await b.get(`/login/link/${token}`)).json()).toEqual({
      refused: 'used',
      code: 'auth.sign_in_link_used',
    })

    const old = links.create(ada, { lifetime: '1h' }).token
    t.clock.advance('2h')
    expect(await (await b.get(`/login/link/${old}`)).json()).toMatchObject({ refused: 'expired' })
    const forged = `${token.split('.')[0]}.AAAA`
    expect(await (await b.get(`/login/link/${forged}`)).json()).toMatchObject({ refused: 'invalid' })
    expect(await (await b.get('/login/link/garbage')).json()).toMatchObject({ refused: 'invalid' })
    expect(() => links.create(ada, { redirect: '//evil.example' })).toThrow('must be a local path')
  })

  test('a link without a redirect goes to /; a deleted user is refused', async () => {
    const bo = await t.users().create({ name: 'Bo', email: 'bo@example.test' })
    const links = t.app.resolve(SignInLinks)
    const first = links.create(bo).token
    expect((await browser(t.call).get(`/login/link/${first}`)).headers.get('location')).toBe('/')
    const second = links.create(bo).token
    await t.db.exec(sql`delete from users where id = ${bo.id}`)
    expect(await (await browser(t.call).get(`/login/link/${second}`)).json()).toMatchObject({ refused: 'invalid' })
  })
})

const operators = table('operators', { id: id(), name: text(), email: text() })
class OperatorRepository extends Repository(operators) {}

describe.skipIf(!DATABASE_URL)('sign-in links with several kinds of users', () => {
  let t: Awaited<ReturnType<typeof authApp>>
  beforeAll(async () => {
    t = await authApp(
      (r) => {
        r.group({ domain: 'www.example.test', middleware: [users('customer')] }, (r) => routes(r, 'customer'))
        r.group({ domain: 'partners.example.test', middleware: [users('operator')] }, (r) => {
          r.group({ middleware: [session(), authenticate()] }, (r) => {
            r.get('/login/link/:token', async (ctx) => {
              try {
                const { user, kind } = await ctx
                  .get(SignInLinks)
                  .for('operator')
                  .consume(ctx.params.token as string)
                await ctx.auth.login(user)
                return { kind, name: ctx.auth.user('operator').name }
              } catch (error) {
                if (error instanceof SignInLinkError) return { refused: error.reason }
                throw error
              }
            })
          })
        })
      },
      [],
      {
        auth: {
          users: { customer: { repository: UserRepository }, operator: { repository: OperatorRepository } },
          passwords: { memoryCost: 4096, timeCost: 1 },
          signInLinks: { lifetime: '15m' },
        },
      },
    )
    await t.db.exec(sql`create table operators (id uuid primary key, name text not null, email text not null)`)
  })
  afterAll(() => t?.drop())

  test('each link signs in on its own kind only; the kind must be chosen', async () => {
    const links = t.app.resolve(SignInLinks)
    const op = await t.app.resolve(OperatorRepository).create({ name: 'Rova Tours', email: 'rova@example.test' })
    expect(() => links.create(op)).toThrow("choose one with .for('<kind>')")

    const { token, expiresAt } = links.for('operator').create(op)
    expect(expiresAt.toISOString()).toBe('2027-03-01T08:15:00.000Z') // config auth.signInLinks.lifetime
    const partners = (path: string, init?: RequestInit) => t.call(`http://partners.example.test${path}`, init)
    const www = (path: string, init?: RequestInit) => t.call(`http://www.example.test${path}`, init)
    // an operator's link on the customers' site is refused, and is not used up by it
    expect(await (await browser(www).get(`/login/link/${token}`)).json()).toMatchObject({ refused: 'invalid' })
    expect(await (await browser(partners).get(`/login/link/${token}`, 'application/json')).json()).toEqual({
      kind: 'operator',
      name: 'Rova Tours',
    })
  })
})
