import { afterEach, expect, test } from 'bun:test'
import { type Application, Logger } from '@tsootr/core'
import { currentContext } from '@tsootr/core/internal'
import { formatSse, HttpKernel, sse, sseEvent } from '../src'
import { httpApp } from './support'

let app: Application | undefined
afterEach(async () => {
  await app?.resolve(HttpKernel).stop(100)
  await app?.shutdown()
  app = undefined
})

test('formatSse: strings as they are, objects as JSON, event / id / retry fields, multi-line data', () => {
  expect(formatSse('hi')).toBe('data: hi\n\n')
  expect(formatSse({ a: 1 })).toBe('data: {"a":1}\n\n')
  expect(formatSse(sseEvent({ event: 'token', data: 'Hel', id: '7', retry: 2000 }))).toBe(
    'event: token\nid: 7\nretry: 2000\ndata: Hel\n\n',
  )
  expect(formatSse('line one\nline two')).toBe('data: line one\ndata: line two\n\n')
})

test('sse(): headers, a done event, an error event, and the request context while the source runs', async () => {
  const h = await httpApp((r) => {
    r.get('/stream', () =>
      sse(
        (async function* () {
          yield 'a'
          yield sseEvent({ event: 'who', data: { requestId: currentContext()?.requestId } })
        })(),
        { done: 'done', heartbeat: false },
      ),
    )
    r.get('/fail', () =>
      sse(
        (async function* () {
          yield 'a'
          throw new Error('model unavailable')
        })(),
        { heartbeat: false },
      ),
    )
  })
  app = h.app
  const res = await h.call('/stream', { headers: { 'x-request-id': 'req-42' } })
  expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
  expect(res.headers.get('cache-control')).toBe('no-cache')
  expect(res.headers.get('x-accel-buffering')).toBe('no')
  expect(await res.text()).toBe('data: a\n\nevent: who\ndata: {"requestId":"req-42"}\n\nevent: done\ndata: {}\n\n')
  expect(await (await h.call('/fail')).text()).toBe(
    'data: a\n\nevent: error\ndata: {"message":"model unavailable"}\n\n',
  )
})

test('sse(): a heartbeat comment while idle; when the client goes away the source is closed', async () => {
  let closed = false
  // waiting for its next item (a subscription, a model between tokens): return() is what the client's leaving calls
  const waiting: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      let sent = false
      return {
        next: () => {
          if (sent) return new Promise<IteratorResult<string>>(() => {})
          sent = true
          return Promise.resolve({ value: 'first', done: false })
        },
        return: async () => {
          closed = true
          return { value: undefined, done: true }
        },
      }
    },
  }
  const h = await httpApp((r) => {
    r.get('/idle', () => sse(waiting, { heartbeat: 20 }))
  })
  app = h.app
  const res = await h.call('/idle')
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(': ping')) text += decoder.decode((await reader.read()).value)
  expect(text).toStartWith('data: first\n\n')
  await reader.cancel()
  await Bun.sleep(10)
  expect(closed).toBe(true)
})

test('lastEventId(): the Last-Event-ID header, else ?lastEventId=', async () => {
  const h = await httpApp((r) => {
    r.get('/resume', ({ request }) => ({ id: request.lastEventId() ?? null }))
  })
  app = h.app
  expect(await (await h.call('/resume', { headers: { 'last-event-id': '41' } })).json()).toEqual({ id: '41' })
  expect(await (await h.call('/resume?lastEventId=9')).json()).toEqual({ id: '9' })
  expect(await (await h.call('/resume')).json()).toEqual({ id: null })
})

/** A served app (a real Bun.serve on a free port) with a WebSocket route behind a middleware. */
test('stop(): server-sent event streams end instead of holding the shutdown', async () => {
  const h = await httpApp((r) => {
    r.get('/events', () =>
      sse(
        (async function* () {
          yield 'x'
          await new Promise(() => {})
        })(),
        { heartbeat: false },
      ),
    )
  })
  app = h.app
  app.singleton(Logger, () => Logger.null())
  const server = h.kernel.listen({ port: 0, hostname: '127.0.0.1' })
  const res = await fetch(`http://127.0.0.1:${server.port}/events`)
  const body = res.text()
  const started = Date.now()
  await h.kernel.stop(5000)
  expect(await body).toBe('data: x\n\n')
  expect(Date.now() - started).toBeLessThan(3000) // not the 5 s timeout
  app = undefined
})
