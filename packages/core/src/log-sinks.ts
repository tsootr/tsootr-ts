import { AsyncLocalStorage } from 'node:async_hooks'
import type { LogFields, LogLevel } from './logger'

/** One log entry as a destination receives it: fields already redacted and JSON-safe. */
export type LogEntry = { time: string; level: LogLevel; message: string; fields: LogFields }

/** What a destination receives at once: the entries, how many more were left out, and who sent them. */
export type LogBatch = {
  entries: LogEntry[]
  /** Entries not in `entries`: over the batch size, over the rate limit, or dropped from a full queue. */
  omitted: number
  /** Names the app in an alert: `Acme · production · web`. */
  title: string
}

/**
 * A log destination that sends entries elsewhere: a chat, SMS, an HTTP API. The logger batches and rate-limits
 * what it gets, never awaits it from `log()`, and reports its failures to stderr (RFC 0003, `log.*`).
 *
 * ```ts
 * class TelegramSink implements LogSink {
 *   async write(batch: LogBatch) { await fetch(url, { method: 'POST', body: formatAlert(batch, { … }) }) }
 * }
 * ```
 */
export interface LogSink {
  write(batch: LogBatch): Promise<void>
}

/** How a remote destination is fed. */
export type DeliveryOptions = {
  /** How long entries wait to be sent together (default 5 s). */
  waitMs?: number
  /** Most entries in one batch; the rest are counted in `omitted` (default 10). */
  max?: number
  /** Most batches sent per `perMs` (default 20 a minute); entries wait for a free slot, then go as one batch. */
  limit?: { count: number; perMs: number }
  /** Most entries waiting; the oldest are dropped first and counted (default 1000). */
  queue?: number
}

/** The sinks sending in the current async flow: what they log skips them, so a sink never feeds itself. */
const sending = new AsyncLocalStorage<ReadonlySet<object>>()

/** Is `sink` sending in this async flow (so an entry logged now must not go back to it)? */
export const isSending = (sink: object): boolean => sending.getStore()?.has(sink) ?? false

/**
 * Feeds one `LogSink`: queues entries, sends them in batches within the rate limit, and never throws. A failure is
 * written to stderr at most once a minute, not to the logger, which would send it here again.
 */
export class QueuedSink {
  private queue: LogEntry[] = []
  private dropped = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private sentAt: number[] = []
  private inFlight = new Set<Promise<void>>()
  private lastWarning = 0
  private sink: LogSink | undefined

  constructor(
    private readonly name: string,
    private readonly make: () => LogSink,
    private readonly title: string,
    private readonly options: DeliveryOptions = {},
  ) {}

  push(entry: LogEntry): void {
    this.queue.push(entry)
    if (this.queue.length > (this.options.queue ?? 1000)) {
      this.queue.shift()
      this.dropped++
    }
    this.schedule(this.options.waitMs ?? 5000)
  }

  /** Send what waits now, within the rate limit, and wait for sends in flight (shutdown, tests). */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.send()
    await Promise.all(this.inFlight)
  }

  private schedule(ms: number): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.send()
    }, ms)
    // a waiting alert never keeps the process alive: shutdown flushes it (Application.shutdown → Logger.flush)
    this.timer.unref?.()
  }

  private send(): void {
    if (!this.queue.length) return
    const { count, perMs } = this.options.limit ?? { count: 20, perMs: 60_000 }
    const now = Date.now()
    this.sentAt = this.sentAt.filter((t) => now - t < perMs)
    if (this.sentAt.length >= count) {
      // over the limit: the entries keep waiting (bounded by `queue`), and go as one batch once a slot frees
      this.schedule(perMs - (now - (this.sentAt[0] as number)))
      return
    }
    this.sentAt.push(now)
    const entries = this.queue.splice(0)
    const max = this.options.max ?? 10
    const batch: LogBatch = {
      entries: entries.slice(0, max),
      omitted: Math.max(0, entries.length - max) + this.dropped,
      title: this.title,
    }
    this.dropped = 0
    const run = sending.run(new Set([...(sending.getStore() ?? []), this]), async () => {
      try {
        this.sink ??= this.make()
        await this.sink.write(batch)
      } catch (error) {
        this.warn(error)
      }
    })
    this.inFlight.add(run)
    void run.finally(() => this.inFlight.delete(run))
  }

  private warn(error: unknown): void {
    if (Date.now() - this.lastWarning < 60_000) return
    this.lastWarning = Date.now()
    const reason = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[tsootr] log destination "${this.name}" failed: ${reason}\n`)
  }
}

/** A field value on one line: errors as `Name: message`, objects as JSON, long values cut. */
function show(value: unknown): string {
  const error = value as { name?: unknown; message?: unknown; stack?: unknown } | null
  const text =
    typeof value === 'string'
      ? value
      : error && typeof error === 'object' && typeof error.message === 'string' && 'stack' in error
        ? `${String(error.name)}: ${error.message}`
        : JSON.stringify(value)
  return text.length > 200 ? `${text.slice(0, 199)}…` : text
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/**
 * A batch as alert text. `short`: one line for SMS, `[title] ERROR message (+2 more)`. `chat`: the title, then each
 * entry with its fields in a code block; entries that do not fit in `maxLength` are counted as more.
 */
export function formatAlert(batch: LogBatch, options: { maxLength: number; style: 'chat' | 'short' }): string {
  const { entries, title } = batch
  if (options.style === 'short') {
    const first = entries[0]
    const more = entries.length - 1 + batch.omitted
    const suffix = more > 0 ? ` (+${more} more)` : ''
    const line = first ? `${first.level.toUpperCase()} ${first.message}` : `${batch.omitted} entries not shown`
    return `${cut(`[${title}] ${line}`, options.maxLength - suffix.length)}${suffix}`
  }
  const head = `**${title}**\n\`\`\`\n`
  const blocks = entries.map((e) => {
    const fields = Object.entries(e.fields).map(([k, v]) => `  ${k}=${show(v)}`)
    return [`${e.level.toUpperCase()} ${e.time.slice(11, 19)} ${e.message}`, ...fields].join('\n')
  })
  // keep whole entries while they fit; the others are counted, so the message never ends mid-entry
  for (let kept = blocks.length; kept >= 0; kept--) {
    const more = blocks.length - kept + batch.omitted
    const text = `${head}${blocks.slice(0, kept).join('\n')}\n\`\`\`${more > 0 ? `\n+${more} more not shown` : ''}`
    if (text.length <= options.maxLength || kept === 0) return cut(text, options.maxLength)
  }
  return head
}

/** Posts a batch to an incoming-webhook URL, as one chat message. */
class WebhookSink implements LogSink {
  constructor(
    private readonly service: string,
    private readonly url: string,
    private readonly maxLength: number,
    private readonly body: (text: string) => unknown,
  ) {}

  async write(batch: LogBatch): Promise<void> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.body(formatAlert(batch, { maxLength: this.maxLength, style: 'chat' }))),
      signal: AbortSignal.timeout(10_000),
    })
    // the status only: a webhook URL holds its secret, and the answer may echo it
    if (!res.ok) throw new Error(`${this.service} answered ${res.status}`)
  }
}

/** A Discord channel, through its webhook URL (Server settings → Integrations → Webhooks). */
export class DiscordSink extends WebhookSink {
  constructor(url: string) {
    super('Discord', url, 2000, (content) => ({ content, allowed_mentions: { parse: [] } }))
  }
}

/** A Slack channel, through an incoming-webhook URL. */
export class SlackSink extends WebhookSink {
  constructor(url: string) {
    super('Slack', url, 3000, (text) => ({ text }))
  }
}
