import { afterEach, expect, test } from 'bun:test'
import { type Application, HttpError, inject, UnauthorizedError } from '@tsootr/core'
import { type AfterInfo, type Fail, Validator, v } from '@tsootr/validation'
import { type HttpContext, RequestHandler, redirect } from '../src'
import { httpApp } from './support'

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

const steps: string[] = []

@inject()
class Greeter {
  greet(name: string) {
    return `Hello ${name}`
  }
}

const Subscribe = v.object({ email: v.email(), name: v.string().min(2) })
type SubscribeInput = v.infer<typeof Subscribe>

@inject(Greeter)
class SubscribeHandler extends RequestHandler<SubscribeInput> {
  constructor(private greeter: Greeter) {
    super()
  }
  authorize({ request }: HttpContext) {
    steps.push('authorize')
    const who = request.header('x-who')
    if (who === 'nobody') throw new UnauthorizedError()
    if (who === 'expired') throw new HttpError('http.csrf_mismatch', 'The page expired.', { status: 419 })
    return who !== 'banned' // false → 403
  }
  validate({ request }: HttpContext) {
    steps.push('validate')
    return request.validate(Subscribe)
  }
  async handle(_ctx: HttpContext, input: SubscribeInput) {
    steps.push('handle')
    if (input.name === 'Redirect') return redirect().to('/thanks')
    return { message: this.greeter.greet(input.name), email: input.email }
  }
}

/** A Validator with a server check, used by a handler: live validation runs it per field. */
@inject()
class Unique extends Validator {
  schema = v.object({ email: v.email(), name: v.string().min(2) })
  async after(data: { email?: string }, fail: Fail, { only }: AfterInfo) {
    if (only && !only.includes('email')) return
    if (data.email === 'taken@example.test') fail('email', 'Already taken.')
  }
}
@inject()
class SignupHandler extends RequestHandler<{ email: string; name: string }> {
  authorize() {}
  validate({ request }: HttpContext) {
    return request.validate(Unique)
  }
  async handle() {
    steps.push('signup handled')
    return { ok: true }
  }
}

/** A plain single-action class: handle(ctx) only, as before. */
@inject()
class Ping {
  handle() {
    return { pong: true }
  }
}

async function app_() {
  const h = await httpApp((r) => {
    r.post('/subscribe', SubscribeHandler).name('subscribe')
    r.post('/signup', SignupHandler)
    r.post('/declared', SubscribeHandler).validates(v.object({ email: v.email() })) // explicit wins
    r.get('/ping', Ping)
  })
  app = h.app
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    h.call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  return { ...h, post }
}

test('authorize, then validate, then handle with the validated input; DI; any return value', async () => {
  const { post } = await app_()
  steps.length = 0
  const res = await post('/subscribe', { email: 'ada@example.test', name: 'Ada', extra: 'dropped' })
  expect(await res.json()).toEqual({ message: 'Hello Ada', email: 'ada@example.test' })
  expect(steps).toEqual(['authorize', 'validate', 'handle'])
  const moved = await post('/subscribe', { email: 'ada@example.test', name: 'Redirect' }, { accept: 'text/html' })
  expect([moved.status, moved.headers.get('location')]).toEqual([303, '/thanks'])
})

test('a refusal stops everything: 401, 419, and false → 403; invalid input → 422 without handle', async () => {
  const { post } = await app_()
  for (const [who, status] of [
    ['nobody', 401],
    ['expired', 419],
    ['banned', 403],
  ] as const) {
    steps.length = 0
    const res = await post('/subscribe', { email: 'ada@example.test', name: 'Ada' }, { 'x-who': who })
    expect(res.status).toBe(status)
    expect(steps).toEqual(['authorize'])
  }
  steps.length = 0
  const invalid = await post('/subscribe', { email: 'nope', name: 'A' })
  expect(invalid.status).toBe(422)
  expect(Object.keys((await invalid.json()).errors).sort()).toEqual(['email', 'name'])
  expect(steps).toEqual(['authorize', 'validate'])
})

test('live validation needs no .validates(): authorize and validate for the asked fields, never handle', async () => {
  const { post } = await app_()
  steps.length = 0
  const live = (path: string, body: unknown, fields: string, headers: Record<string, string> = {}) =>
    post(path, body, { 'x-tsootr-validate': fields, ...headers })

  const ok = await live('/subscribe', { email: 'ada@example.test' }, 'email') // name empty: not asked
  expect([ok.status, ok.headers.get('x-tsootr-validated'), ok.headers.get('vary')]).toEqual([
    204,
    '1',
    'X-Tsootr-Validate',
  ])
  const bad = await live('/subscribe', { email: 'nope' }, 'email')
  expect([bad.status, Object.keys((await bad.json()).errors)]).toEqual([422, ['email']])
  expect((await live('/subscribe', { email: 'ada@example.test' }, 'email', { 'x-who': 'banned' })).status).toBe(403)
  expect(steps).not.toContain('handle')

  // a Validator's after() runs as soon as the asked field passes
  const taken = await live('/signup', { email: 'taken@example.test' }, 'email')
  expect([taken.status, (await taken.json()).errors]).toEqual([422, { email: ['Already taken.'] }])
  expect(steps).not.toContain('signup handled')

  // a declared .validates() wins: the handler is not asked
  steps.length = 0
  expect((await live('/declared', { email: 'ada@example.test' }, 'email', { 'x-who': 'banned' })).status).toBe(204)
  expect(steps).toEqual([])
})

test('a plain single-action class still works', async () => {
  const { call } = await app_()
  expect(await (await call('/ping')).json()).toEqual({ pong: true })
})
