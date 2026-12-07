import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { EventBus, inject } from '@tsootr/core'
import { sql } from '@tsootr/database'
import { type HttpContext, json, type RouteRegistrar, redirect } from '@tsootr/http'
import { session } from '@tsootr/http/middleware'
import {
  ability,
  auth,
  authenticate,
  Hash,
  LoginFailed,
  LoginSucceeded,
  Otp,
  type OtpMessage,
  Policy,
  RecoveryCodeUsed,
  Tokens,
  TwoFactor,
  totpCode,
} from '../src'
import { type AuthUser, authApp, browser, DATABASE_URL } from './support'

@inject()
class InvoicePolicy extends Policy {
  view(user: AuthUser, invoice: { ownerId: string }) {
    return invoice.ownerId === user.id
  }
}

const field = async (ctx: HttpContext, key: string) => String((await ctx.request.body())[key] ?? '')

const routes = (r: RouteRegistrar) => {
  r.group({ middleware: [session(), authenticate()] }, (r) => {
    r.get('/login', () => 'login page').name('login')
    r.post('/login', async (ctx) => {
      const user = await ctx.auth.attempt(await field(ctx, 'email'), await field(ctx, 'password'))
      if (!user) return json({ error: 'credentials' }, { status: 422 })
      if (ctx.auth.twoFactorPending) return json({ twoFactor: true })
      return redirect().intended('/dashboard')
    })
    r.post('/login/phone', async (ctx) => {
      await ctx.get(Otp).send(await field(ctx, 'phone'))
      return json({ sent: true })
    })
    r.post('/login/phone/verify', async (ctx) => {
      const user = await ctx.auth.attemptOtp(await field(ctx, 'phone'), await field(ctx, 'code'))
      return user ? redirect().to('/dashboard') : json({ error: 'code' }, { status: 422 })
    })
    r.post('/two-factor', async (ctx) => {
      if (!(await ctx.auth.completeTwoFactor(await field(ctx, 'code')))) return json({ error: 'code' }, { status: 422 })
      return redirect().to(ctx.auth.usedRecoveryCode ? '/security' : '/dashboard')
    })
    r.post('/logout', async (ctx) => {
      await ctx.auth.logout()
      return redirect().to('/')
    })
    r.group({ middleware: [auth()] }, (r) => {
      r.get('/dashboard', (ctx) => ({ hello: ctx.auth.user().name, guard: ctx.auth.guard }))
      r.get('/invoices/:owner', async (ctx) => {
        await ctx.auth.authorize(InvoicePolicy, 'view', { ownerId: ctx.params.owner as string })
        return { ok: true }
      })
    })
  })
  r.get('/api/invoices', (ctx) => ({ user: ctx.auth.user().name, guard: ctx.auth.guard })).middleware(
    authenticate(),
    auth('token'),
    ability('invoices:read'),
  )
}

describe.skipIf(!DATABASE_URL)('auth over HTTP, against PostgreSQL', () => {
  let t: Awaited<ReturnType<typeof authApp>>
  const sent: OtpMessage[] = []
  const events: string[] = []
  const makeUser = async (values: { email?: string; phone?: string; name?: string; password?: string } = {}) =>
    t.users().create({
      name: values.name ?? 'Ada',
      email: values.email ?? null,
      phone: values.phone ?? null,
      passwordHash: values.password ? await t.app.resolve(Hash).make(values.password) : null,
    })

  beforeAll(async () => {
    t = await authApp(routes)
    t.app.resolve(Otp).useSender(async (m) => void sent.push(m))
    const bus = t.app.resolve(EventBus)
    bus.on(LoginSucceeded, ({ userId }) => void events.push(`ok:${userId}`))
    bus.on(LoginFailed, ({ reason }) => void events.push(`failed:${reason}`))
    bus.on(RecoveryCodeUsed, ({ remaining }) => void events.push(`recovery:${remaining}`))
  })
  afterAll(() => t?.drop())

  test('password login: guests are sent to the login page, then back where they wanted to go', async () => {
    const ada = await makeUser({ email: 'ada@example.test', password: 'correct horse' })
    const b = browser(t.call)
    const guest = await b.get('/dashboard')
    expect([guest.status, guest.headers.get('location')]).toEqual([302, '/login'])
    expect((await b.get('/dashboard', 'application/json')).status).toBe(401)

    const before = [...b.jar.values()]
    expect((await b.post('/login', { email: 'ada@example.test', password: 'nope' })).status).toBe(422)
    const ok = await b.post('/login', { email: ' ADA@example.test ', password: 'correct horse' })
    expect(ok.headers.get('location')).toBe('/dashboard')
    expect([...b.jar.values()]).not.toEqual(before) // a new session id: no fixation
    expect(await (await b.get('/dashboard', 'application/json')).json()).toEqual({ hello: 'Ada', guard: 'web' })
    expect(events.slice(-2)).toEqual(['failed:credentials', `ok:${ada.id}`])

    await b.post('/logout', {})
    expect((await b.get('/dashboard', 'application/json')).status).toBe(401)
  })

  test('an unknown email fails like a wrong password; failures are throttled per email and IP (429)', async () => {
    const b = browser(t.call)
    for (let i = 0; i < 5; i++)
      expect((await b.post('/login', { email: 'who@x.test', password: 'x' })).status).toBe(422)
    expect((await b.post('/login', { email: 'who@x.test', password: 'x' })).status).toBe(429)
    expect(events.at(-1)).toBe('failed:throttled')
  })

  test('phone + one-time code: sent once, accepted once; wrong codes count; codes are stored only as an HMAC', async () => {
    const rova = await makeUser({ phone: '+261341234567', name: 'Rova' })
    const b = browser(t.call)
    expect((await b.post('/login/phone', { phone: '0341234567' })).status).toBe(500) // not E.164: refused
    expect((await b.post('/login/phone', { phone: '+261341234567' })).status).toBe(200)
    const { code } = sent.at(-1) as OtpMessage
    expect(code).toMatch(/^\d{6}$/)
    expect(sent.at(-1)).toMatchObject({ destination: '+261341234567', channel: 'sms', expiresInMinutes: 10 })
    const stored = await t.db.value<string>(sql`select code_hash from tsootr_otp_codes`)
    expect(stored).not.toContain(code)

    const wrong = code === '000000' ? '111111' : '000000'
    expect((await b.post('/login/phone/verify', { phone: '+261341234567', code: wrong })).status).toBe(422)
    const ok = await b.post('/login/phone/verify', { phone: '+261341234567', code })
    expect(ok.headers.get('location')).toBe('/dashboard')
    expect(await (await b.get('/dashboard', 'application/json')).json()).toEqual({ hello: 'Rova', guard: 'web' })
    expect(events.slice(-2)).toEqual(['failed:otp', `ok:${rova.id}`])
    // used once
    expect(await t.app.resolve(Otp).verify('+261341234567', code)).toBe(false)
  })

  test('codes: a new one replaces the old; used up after 5 wrong guesses; sending is rate-limited; expiry', async () => {
    const otp = t.app.resolve(Otp)
    const phone = '+254712345678'
    await otp.send(phone, { purpose: 'verify' })
    const first = (sent.at(-1) as OtpMessage).code
    await otp.send(phone, { purpose: 'verify' })
    const second = (sent.at(-1) as OtpMessage).code
    if (first !== second) expect(await otp.verify(phone, first, 'verify')).toBe(false)
    expect(await otp.verify(phone, second, 'login')).toBe(false) // bound to its purpose
    for (let i = 0; i < 5; i++) await otp.verify(phone, second === '000000' ? '111111' : '000000', 'verify')
    expect(await otp.verify(phone, second, 'verify')).toBe(false) // used up

    await otp.send(phone, { purpose: 'verify' })
    const third = (sent.at(-1) as OtpMessage).code
    await expect(otp.send(phone, { purpose: 'verify' })).rejects.toThrow() // 3 per 10 minutes
    t.clock.advance('11m')
    expect(await otp.verify(phone, third, 'verify')).toBe(false) // expired
  })

  test('a rollback does not give wrong guesses back', async () => {
    const otp = t.app.resolve(Otp)
    const phone = '+221771234567'
    await otp.send(phone)
    const { code } = sent.at(-1) as OtpMessage
    await t.db
      .transaction(async () => {
        await otp.verify(phone, code === '000000' ? '111111' : '000000')
        throw new Error('rollback')
      })
      .catch(() => {})
    expect(await t.db.value<number>(sql`select attempts from tsootr_otp_codes where destination = ${phone}`)).toBe(1)
  })

  test('two-factor: a password alone is not enough; a TOTP code finishes the login, once', async () => {
    const grace = await makeUser({ email: 'grace@example.test', password: 'pw-grace', name: 'Grace' })
    const twoFactor = t.app.resolve(TwoFactor)
    const { secret } = await twoFactor.enable(grace, 'grace@example.test')
    const codes = await twoFactor.confirm(grace, totpCode(secret, t.clock.now()))
    expect(codes).toHaveLength(8)
    expect(await t.db.value<string>(sql`select secret from tsootr_two_factor`)).not.toBe(secret) // encrypted

    t.clock.advance('30s')
    const b = browser(t.call)
    expect(await (await b.post('/login', { email: 'grace@example.test', password: 'pw-grace' })).json()).toEqual({
      twoFactor: true,
    })
    expect((await b.get('/dashboard', 'application/json')).status).toBe(401)
    expect((await b.post('/two-factor', { code: '000000' })).status).toBe(422)
    const done = await b.post('/two-factor', { code: totpCode(secret, t.clock.now()) })
    expect(done.headers.get('location')).toBe('/dashboard')
    expect((await b.get('/dashboard', 'application/json')).status).toBe(200)
    expect(events.some((e) => e.startsWith('recovery:'))).toBe(false) // an app code is not a recovery code
    // a recovery code works once
    expect(await twoFactor.verify(grace, codes?.[0] as string)).toBe(true)
    expect(events.at(-1)).toBe('recovery:7')
    expect(await twoFactor.verify(grace, codes?.[0] as string)).toBe(false)
    expect(events.at(-1)).toBe('recovery:7')
  })

  test('two-factor: a recovery code finishes the login, in any case, and the app is told', async () => {
    const lena = await makeUser({ email: 'lena@example.test', password: 'pw-lena', name: 'Lena' })
    const twoFactor = t.app.resolve(TwoFactor)
    const { secret } = await twoFactor.enable(lena, 'lena@example.test')
    const [first, second] = (await twoFactor.confirm(lena, totpCode(secret, t.clock.now()))) as [string, string]
    expect(first).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/)

    const b = browser(t.call)
    await b.post('/login', { email: 'lena@example.test', password: 'pw-lena' })
    expect((await b.post('/two-factor', { code: 'not-a-code' })).status).toBe(422)
    // typed in capitals, without its dashes
    const done = await b.post('/two-factor', { code: ` ${first.replaceAll('-', '').toUpperCase()} ` })
    expect(done.headers.get('location')).toBe('/security')
    expect((await b.get('/dashboard', 'application/json')).status).toBe(200)
    expect(events.slice(-2)).toEqual(['recovery:7', `ok:${lena.id}`])
    expect(await twoFactor.remainingRecoveryCodes(lena)).toBe(7)
    expect(await twoFactor.check(lena, first)).toBeNull()
    expect(await twoFactor.check(lena, second)).toBe('recovery')
  })

  test('policies: 403 for another owner, 200 for the owner', async () => {
    const lin = await makeUser({ email: 'lin@example.test', password: 'pw-lin', name: 'Lin' })
    const b = browser(t.call)
    await b.post('/login', { email: 'lin@example.test', password: 'pw-lin' })
    expect((await b.get('/invoices/someone-else', 'application/json')).status).toBe(403)
    expect((await b.get(`/invoices/${lin.id}`, 'application/json')).status).toBe(200)
  })

  test('API tokens: Bearer, abilities, expiry, revocation; only a hash is stored', async () => {
    const kofi = await makeUser({ email: 'kofi@example.test', name: 'Kofi' })
    const tokens = t.app.resolve(Tokens)
    const bearer = (token: string) => t.call('/api/invoices', { headers: { authorization: `Bearer ${token}` } })
    const reader = await tokens.create(kofi, { name: 'pos', abilities: ['invoices:*'], expiresIn: '1h' })
    expect(await (await bearer(reader.plainText)).json()).toEqual({ user: 'Kofi', guard: 'token' })
    const other = await tokens.create(kofi, { name: 'crm', abilities: ['customers:read'] })
    expect((await bearer(other.plainText)).status).toBe(403)
    expect((await bearer(`${reader.token.id}.wrong`)).status).toBe(401)
    expect(
      await t.db.value<number>(
        sql`select count(*)::int from tsootr_access_tokens where token_hash like '%' || ${reader.plainText.split('.')[1]} || '%'`,
      ),
    ).toBe(0)
    t.clock.advance('2h')
    expect((await bearer(reader.plainText)).status).toBe(401)
    await tokens.revoke(other.token.id)
    expect((await bearer(other.plainText)).status).toBe(401)
  })
})
