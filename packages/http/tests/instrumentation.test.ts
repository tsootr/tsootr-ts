import { expect, test } from 'bun:test'
import { Instrumentation, NotFoundError, type Observation } from '@tsootr/core'
import { httpApp } from './support'

const observe = async (routes: Parameters<typeof httpApp>[0]) => {
  const t = await httpApp(routes)
  const seen: Observation[] = []
  t.app.resolve(Instrumentation).observe((o) => seen.push(o))
  // the request is reported once its response body has been read (in the background)
  const settle = () => Bun.sleep(5)
  return { ...t, seen, settle }
}

test('a request: method, route, status, payload, response headers and body, in its batch', async () => {
  const { call, seen, settle } = await observe((r) => {
    r.post('/orders/:id', async (ctx) => ({ id: ctx.params.id, got: await ctx.request.body() })).name('orders.update')
  })
  const res = await call('/orders/7?x=1', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer secret' },
    body: JSON.stringify({ qty: 2 }),
  })
  expect(await res.json()).toEqual({ id: '7', got: { qty: 2 } })
  await settle()
  const [request] = seen.filter((o) => o.kind === 'request')
  expect(request?.requestId).toBe(res.headers.get('x-request-id') as string)
  expect(request?.data).toMatchObject({
    method: 'POST',
    path: '/orders/7',
    route: 'orders.update',
    routePath: '/orders/:id',
    status: 200,
    query: { x: '1' },
    payload: { qty: 2 },
    headers: { authorization: 'Bearer secret' }, // raw: the observer redacts
    response: JSON.stringify({ id: '7', got: { qty: 2 } }),
  })
})

test('an exception is reported with its class, status and stack; streams are not read', async () => {
  const { call, seen, settle } = await observe((r) => {
    r.get('/missing', () => {
      throw new NotFoundError('order')
    })
    r.get(
      '/events',
      () => new Response(new ReadableStream({ start: () => {} }), { headers: { 'content-type': 'text/event-stream' } }),
    )
  })
  expect((await call('/missing')).status).toBe(404)
  const stream = await call('/events')
  await settle()
  const exception = seen.find((o) => o.kind === 'exception')
  expect(exception?.data).toMatchObject({ class: 'NotFoundError', status: 404, path: '/missing' })
  expect(String(exception?.data.stack)).toContain('NotFoundError')
  const requests = seen.filter((o) => o.kind === 'request').map((o) => [o.data.path, o.data.status, o.data.response])
  expect(requests).toEqual([
    ['/missing', 404, expect.stringContaining('"status":404')],
    ['/events', 200, undefined],
  ])
  await stream.body?.cancel()
})
