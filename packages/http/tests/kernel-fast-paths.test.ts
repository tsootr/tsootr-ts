import { afterEach, describe, expect, test } from 'bun:test'
import type { Application } from '@tsootr/core'
import { HttpKernel } from '../src'
import { json } from '../src/responses'
import { httpApp } from './support'

// The kernel skips work on common requests (no copied response, a Map lookup for static routes, the client IP looked
// up on demand). These tests pin the behaviour those shortcuts must keep.

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

describe('json()', () => {
  test('bigint → string, Date → ISO, toJSON() respected; content-type set unless given', async () => {
    const res = json({ big: 12345678901234567890n, at: new Date(0), money: { toJSON: () => '12.50 EUR' } })
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await res.text()).toBe('{"big":"12345678901234567890","at":"1970-01-01T00:00:00.000Z","money":"12.50 EUR"}')
    const typed = json({ a: 1 }, { status: 201, headers: { 'content-type': 'application/problem+json' } })
    expect(typed.status).toBe(201)
    expect(typed.headers.get('content-type')).toBe('application/problem+json')
  })

  test('other stringify errors still throw', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => json(cyclic)).toThrow(TypeError)
  })
})

describe('finalising the response', () => {
  test("ctx.response's headers, cookies, Vary and status are merged into the handler's Response", async () => {
    const h = await httpApp((r) => {
      r.get('/merged', (ctx) => {
        ctx.response.header('x-extra', 'from-ctx').header('x-own', 'ignored').header('vary', 'Cookie, Accept')
        ctx.response.cookie('a', '1').cookie('b', '2')
        ctx.response.status = 202
        return new Response('body', { headers: { 'x-own': 'kept', vary: 'Accept' } })
      })
      r.get('/plain', () => new Response('plain'))
    })
    app = h.app
    const res = await h.call('/merged', { headers: { 'x-request-id': 'req-1' } })
    expect(res.status).toBe(202)
    expect(await res.text()).toBe('body')
    expect(res.headers.get('x-extra')).toBe('from-ctx')
    expect(res.headers.get('x-own')).toBe('kept')
    expect(res.headers.get('vary')).toBe('Accept, Cookie')
    expect(res.headers.getSetCookie().map((c) => c.split(';')[0])).toEqual(['a=1', 'b=2'])
    expect(res.headers.get('x-request-id')).toBe('req-1')

    const plain = await h.call('/plain')
    expect(plain.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/)
    expect(plain.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('HEAD has no body; a response whose headers cannot change is copied', async () => {
    // (securityHeaders() edits headers too, so the copy matters only without it: take the global middleware out)
    class LockedHeaders extends Headers {
      override set(): void {
        throw new TypeError('immutable')
      }
      override append(): void {
        throw new TypeError('immutable')
      }
    }
    const h = await httpApp((r) => {
      r.get('/page', () => new Response('content'))
      r.get('/locked', () => {
        const res = new Response('locked body', { headers: { 'x-upstream': '1' } })
        Object.defineProperty(res, 'headers', { value: new LockedHeaders(res.headers) })
        return res
      })
    })
    app = h.app
    h.kernel.global.length = 0
    const head = await h.call('/page', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect(head.headers.get('x-request-id')).toBeTruthy()

    const locked = await h.call('/locked')
    expect(await locked.text()).toBe('locked body')
    expect(locked.headers.get('x-upstream')).toBe('1')
    expect(locked.headers.get('x-request-id')).toBeTruthy()
  })
})

describe('client IP', () => {
  const ipApp = async (trustedProxies?: string[]) => {
    const h = await httpApp(
      (r) => {
        r.get('/ip', (ctx) => ({ ip: ctx.request.ip() ?? null, again: ctx.request.ip() ?? null }))
        r.get('/no-ip', () => ({ ok: true }))
      },
      trustedProxies ? { http: { trustedProxies } } : {},
    )
    app = h.app
    const kernel = h.app.resolve(HttpKernel)
    const call = (path: string, ip: string | (() => string | undefined), headers: Record<string, string> = {}) =>
      kernel.handle(new Request(`http://example.test${path}`, { headers }), { ip })
    return { call }
  }

  test('looked up only when something asks, and once', async () => {
    const { call } = await ipApp()
    let lookups = 0
    const socket = () => {
      lookups++
      return '203.0.113.7'
    }
    await call('/no-ip', socket)
    expect(lookups).toBe(0)
    expect(await (await call('/ip', socket)).json()).toEqual({ ip: '203.0.113.7', again: '203.0.113.7' })
    expect(lookups).toBe(1)
    // a plain string (what @tsootr/testing passes) still works
    expect(await (await call('/ip', '198.51.100.1')).json()).toEqual({ ip: '198.51.100.1', again: '198.51.100.1' })
  })

  test('X-Forwarded-For only behind a trusted proxy', async () => {
    const { call } = await ipApp(['loopback'])
    const forwarded = { 'x-forwarded-for': '192.0.2.9, 10.0.0.1' }
    expect((await (await call('/ip', '127.0.0.1', forwarded)).json()).ip).toBe('192.0.2.9')
    expect((await (await call('/ip', '203.0.113.7', forwarded)).json()).ip).toBe('203.0.113.7')
  })
})

describe('route matching', () => {
  test('static routes: precedence, HEAD, 405, case and constraints are those of the full scan', async () => {
    const h = await httpApp((r) => {
      r.get('/users/:id', ({ params }) => ({ route: 'param', id: params.id }))
      r.get('/users/me', () => ({ route: 'static' }))
      r.group({ domain: 'admin.example.test' }, (r) => r.get('/users/me', () => ({ route: 'admin' })))
      r.get('/items/:id', ({ params }) => ({ id: params.id })).where('id', /^\d+$/)
      r.post('/only-post', () => ({ route: 'post' }))
    })
    app = h.app
    const body = async (path: string, init?: RequestInit & { host?: string }) => (await h.call(path, init)).json()

    expect(await body('/users/me')).toEqual({ route: 'static' })
    expect(await body('/users/42')).toEqual({ route: 'param', id: '42' })
    expect(await body('/USERS/ME/')).toEqual({ route: 'static' })
    expect(await body('/users/me', { host: 'admin.example.test' })).toEqual({ route: 'admin' })

    const head = await h.call('/users/me', { method: 'HEAD' })
    expect(head.status).toBe(200)

    const notAllowed = await h.call('/only-post')
    expect(notAllowed.status).toBe(405)
    expect(notAllowed.headers.get('allow')).toBe('POST')
    const getOnly = await h.call('/users/me', { method: 'DELETE' })
    expect(getOnly.status).toBe(405)
    expect(getOnly.headers.get('allow')).toBe('GET, HEAD')

    expect(await body('/items/7')).toEqual({ id: '7' })
    expect((await h.call('/items/abc')).status).toBe(404)
  })
})
