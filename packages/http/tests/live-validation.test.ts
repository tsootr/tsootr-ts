import { afterEach, expect, test } from 'bun:test'
import { type Application, inject } from '@tsootr/core'
import { type AfterInfo, type Fail, Validator, v } from '@tsootr/validation'
import type { HttpContext, MiddlewareFn } from '../src'
import { httpApp } from './support'

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

const StoreUser = v.object({
  email: v.email(),
  name: v.string().min(2),
  address: v.object({ city: v.string().min(1) }),
})

test('X-Tsootr-Validate: middleware and the declared schema run, the handler never; errors only for the asked fields', async () => {
  const handled: unknown[] = []
  const seen: string[] = []
  const tracking: MiddlewareFn = (_ctx, next) => {
    seen.push('middleware')
    return next()
  }
  const h = await httpApp((r) => {
    r.post('/users', async ({ request }: HttpContext) => {
      handled.push(await request.validate(StoreUser))
      return { created: true }
    })
      .middleware(tracking)
      .validates(StoreUser)
    r.post('/plain', () => ({ ok: true }))
  })
  app = h.app
  const live = (fields: string, body: unknown, path = '/users') =>
    h.call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-tsootr-validate': fields },
      body: JSON.stringify(body),
    })

  const bad = { email: 'nope', name: 'A', address: { city: '' } }
  const onlyEmail = await live('email', bad)
  expect(onlyEmail.status).toBe(422)
  expect(Object.keys((await onlyEmail.json()).errors)).toEqual(['email'])
  const nested = await live('email,address', bad)
  expect(Object.keys((await nested.json()).errors).sort()).toEqual(['address.city', 'email'])
  expect(Object.keys((await (await live('*', bad)).json()).errors).sort()).toEqual(['address.city', 'email', 'name'])

  const valid = await live('email', { email: 'ada@example.test', name: 'A' }) // other fields' errors don't count
  expect([valid.status, valid.headers.get('x-tsootr-validated')]).toEqual([204, '1'])
  expect(handled).toEqual([]) // never ran
  expect(seen).toEqual(['middleware', 'middleware', 'middleware', 'middleware'])

  const refused = await live('email', bad, '/plain')
  expect(refused.status).toBe(400)
  expect(await refused.json()).toMatchObject({
    code: 'http.no_live_validation',
    title: 'POST /plain does not support live validation: declare .validates(schema) on the route',
  })

  const real = await h.call('/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email: 'ada@example.test', name: 'Ada', address: { city: 'Tana' } }),
  })
  expect(await real.json()).toEqual({ created: true }) // without the header: the handler as usual
})

@inject()
class Taken extends Validator {
  schema = v.object({ email: v.email(), name: v.string().min(2), avatar: v.file().optional() })
  async after(data: { email?: string }, fail: Fail, info: AfterInfo) {
    afterCalls.push(info.only ?? '*')
    if (info.only && !info.only.includes('email')) return
    if (data.email === 'taken@example.test') fail('email', 'This email is already taken.')
  }
  authorize({ request }: { request: { header(n: string): string | undefined } }) {
    return request.header('x-blocked') !== '1'
  }
}
const afterCalls: unknown[] = []

test('after() runs as soon as the asked fields pass (a taken email while the name is empty); authorize(); the flag; Vary', async () => {
  afterCalls.length = 0
  const flags: unknown[] = []
  const watch: MiddlewareFn = (ctx, next) => {
    flags.push(ctx.request.liveValidation ?? null)
    return next()
  }
  const h = await httpApp((r) => {
    r.post('/signup', async ({ request }: HttpContext) => ({ ok: (await request.validate(Taken)).email }))
      .middleware(watch)
      .validates(Taken)
    r.post('/plain', () => ({ ok: true }))
  })
  app = h.app
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    h.call('/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    })

  const taken = await post({ email: 'taken@example.test', name: '' }, { 'x-tsootr-validate': 'email' })
  expect(taken.status).toBe(422)
  expect(taken.headers.get('x-tsootr-validated')).toBe('1') // a live answer, not a submit's 422
  expect((await taken.json()).errors).toEqual({ email: ['This email is already taken.'] })
  expect(afterCalls).toEqual([['email']])

  // the asked field itself is invalid: its own error, after() not run
  const invalid = await post({ email: 'nope' }, { 'x-tsootr-validate': 'email' })
  expect((await invalid.json()).errors).toEqual({ email: [expect.any(String)] })
  expect(afterCalls).toHaveLength(1)

  // asking for name only: after()'s email error is not reported
  expect((await post({ email: 'taken@example.test', name: 'Ada' }, { 'x-tsootr-validate': 'name' })).status).toBe(204)

  // a submit: after() runs once everything passes, with the whole data
  const submit = await post({ email: 'taken@example.test', name: 'Ada' })
  expect([submit.status, (await submit.json()).errors]).toEqual([422, { email: ['This email is already taken.'] }])
  expect(afterCalls.at(-1)).toBe('*')
  expect(submit.headers.get('vary')).toContain('X-Tsootr-Validate')
  expect(submit.headers.get('x-tsootr-validated')).toBeNull()

  // authorize(): 403, live or not
  expect((await post({ email: 'a@b.c', name: 'Ada' }, { 'x-blocked': '1', 'x-tsootr-validate': 'email' })).status).toBe(
    403,
  )
  expect((await post({ email: 'a@b.c', name: 'Ada' }, { 'x-blocked': '1' })).status).toBe(403)

  expect(flags.slice(0, 2)).toEqual([{ fields: ['email'] }, { fields: ['email'] }])
  expect(flags.at(-1)).toBeNull() // a submit
  await post({}, { 'x-tsootr-validate': '*' })
  expect(flags.at(-1)).toEqual({ fields: '*' })

  const ok = await post({ email: 'ada@example.test', name: '' }, { 'x-tsootr-validate': 'email' })
  expect([ok.status, ok.headers.get('vary')]).toEqual([204, 'X-Tsootr-Validate'])
  expect((await h.call('/plain', { method: 'POST' })).headers.get('vary')).toBeNull()
})

test('a multipart live validation checks the files it carries', async () => {
  const h = await httpApp((r) => {
    r.post('/avatar', () => ({ ok: true })).validates(
      v.object({ avatar: v.file({ maxSize: '1kb' }), name: v.string().optional() }),
    )
  })
  app = h.app
  const form = new FormData()
  form.set('avatar', new File([new Uint8Array(4096)], 'big.png', { type: 'image/png' }))
  const res = await h.call('/avatar', {
    method: 'POST',
    headers: { accept: 'application/json', 'x-tsootr-validate': 'avatar' },
    body: form,
  })
  expect(res.status).toBe(422)
  expect(Object.keys((await res.json()).errors)).toEqual(['avatar'])
})

test('an after() written for the whole data does not break a partial live check (it runs on the submit)', async () => {
  @inject()
  class Legacy extends Validator {
    schema = v.object({ email: v.email(), password: v.string().min(8) })
    async after(data: { email: string; password: string }, fail: Fail) {
      if (data.password.toLowerCase().includes(data.email)) fail('password', 'Too close to the email.')
    }
  }
  const h = await httpApp((r) => {
    r.post('/legacy', () => ({ ok: true })).validates(Legacy)
  })
  app = h.app
  const res = await h.call('/legacy', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'x-tsootr-validate': 'email' },
    body: JSON.stringify({ email: 'ada@example.test' }),
  })
  expect(res.status).toBe(204)
})
