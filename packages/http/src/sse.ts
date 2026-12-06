import { currentContext, runInContext } from '@tsootr/core/internal'

/** One server-sent event with its fields. Plain items in `sse()` are `data` only. */
export class SseEvent {
  readonly event?: string
  readonly data?: unknown
  readonly id?: string
  /** Milliseconds the browser waits before reconnecting. */
  readonly retry?: number

  constructor(fields: { event?: string; data?: unknown; id?: string; retry?: number }) {
    Object.assign(this, fields)
  }
}

/** Open streams of this process, ended by the kernel's `stop()` (a deploy must not wait on them). */
const open = new Set<() => void>()

/** @internal End every open `sse()` stream (`HttpKernel.stop()`). */
export function endStreams(): void {
  for (const end of [...open]) end()
}

/** `sseEvent({ event: 'token', data: 'Hel', id: '42' })`. */
export const sseEvent = (fields: { event?: string; data?: unknown; id?: string; retry?: number }) =>
  new SseEvent(fields)

export type SseOptions = {
  /** A `: ping` comment this often (ms) so proxies keep the connection open; false: none. Default 15000. */
  heartbeat?: number | false
  /** An event sent when the source ends (`done` → `event: done`, `data: {}`); default none. */
  done?: string
  /** On a failure, send `event: error` with `{ message }` and end (default true); false: the stream just ends. */
  errors?: boolean
  /** Extra response headers. */
  headers?: Record<string, string>
}

/** One event as text: multi-line data becomes several `data:` lines. Strings are sent as they are, the rest as JSON. */
export function formatSse(item: unknown): string {
  const e = item instanceof SseEvent ? item : new SseEvent({ data: item })
  let out = ''
  if (e.event) out += `event: ${e.event}\n`
  if (e.id !== undefined) out += `id: ${e.id}\n`
  if (e.retry !== undefined) out += `retry: ${e.retry}\n`
  const data = e.data === undefined ? '' : typeof e.data === 'string' ? e.data : JSON.stringify(e.data)
  for (const line of data.split(/\r\n|\r|\n/)) out += `data: ${line}\n`
  return `${out}\n`
}

/**
 * Server-sent events from any async iterable: strings and objects are `data` (objects as JSON), `sseEvent({ event,
 * data, id, retry })` sets the other fields. The source is pulled one item at a time, in the request's context; when
 * the client goes away, its `return()` runs (an AI run stops, a subscription closes). A heartbeat comment keeps
 * proxies from closing an idle stream.
 */
export function sse(source: AsyncIterable<unknown>, options: SseOptions = {}): Response {
  const context = currentContext()
  const encoder = new TextEncoder()
  const iterator = source[Symbol.asyncIterator]()
  const next = () => (context ? runInContext(context, () => iterator.next()) : iterator.next())
  let timer: ReturnType<typeof setInterval> | undefined
  let closed = false
  let end: (() => void) | undefined
  const stop = () => {
    closed = true
    if (timer) clearInterval(timer)
    if (end) open.delete(end)
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      end = () => {
        if (closed) return
        stop()
        void iterator.return?.()
        try {
          controller.close()
        } catch {}
      }
      open.add(end)
      const every = options.heartbeat ?? 15_000
      if (every)
        timer = setInterval(() => {
          if (!closed) controller.enqueue(encoder.encode(': ping\n\n'))
        }, every)
    },
    async pull(controller) {
      try {
        const { value, done } = await next()
        if (closed) return
        if (done) {
          if (options.done) controller.enqueue(encoder.encode(formatSse(sseEvent({ event: options.done, data: {} }))))
          stop()
          controller.close()
          return
        }
        controller.enqueue(encoder.encode(formatSse(value)))
      } catch (error) {
        if (closed) return
        if (options.errors !== false) {
          const message = error instanceof Error ? error.message : String(error)
          controller.enqueue(encoder.encode(formatSse(sseEvent({ event: 'error', data: { message } }))))
        }
        stop()
        controller.close()
      }
    },
    cancel() {
      stop()
      return void (context ? runInContext(context, () => iterator.return?.()) : iterator.return?.())
    },
  })
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
      ...options.headers,
    },
  })
}
