import { TsootrError } from '@tsootr/core'

/** How long to wait between attempts (RFC 0006 §2). */
export type Backoff = { strategy: 'exponential' | 'fixed'; base_ms: number; max_ms?: number }

/**
 * A job as every kit stores it (RFC 0006 §2, `spec/schemas/job-envelope.schema.json`). Field names are snake_case
 * because the envelope is shared with Rust, Python and Go workers. Unknown fields are kept as they are.
 */
export type Envelope = {
  spec: 'tsootr.job/1'
  id: string
  name: string
  queue: string
  payload: unknown
  attempt: number
  max_attempts: number
  backoff?: Backoff
  timeout_ms?: number
  available_at: string
  created_at: string
  unique_key: string | null
  meta?: { traceparent?: string; tenant?: string; locale?: string; origin?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** `<module>.<verb_noun>` in snake_case: stable across languages, never a class name. */
export const JOB_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
export const QUEUE_NAME = /^[a-z][a-z0-9_-]{0,62}$/

export const DEFAULT_BACKOFF: Backoff = { strategy: 'exponential', base_ms: 5_000, max_ms: 600_000 }
export const DEFAULT_TIMEOUT_MS = 60_000
export const DEFAULT_MAX_ATTEMPTS = 3

export function checkJobName(name: string): void {
  if (!JOB_NAME.test(name))
    throw new TsootrError(
      'queue.bad_job_name',
      `Job name "${name}" must be <module>.<verb_noun> in snake_case, e.g. "invoices.send_reminder" (RFC 0006 §2)`,
    )
}

export function checkQueueName(queue: string): void {
  if (!QUEUE_NAME.test(queue))
    throw new TsootrError('queue.bad_queue_name', `Queue name "${queue}" must match ${QUEUE_NAME} (RFC 0006 §2)`)
}

/**
 * The delay before the next attempt, after attempt `attempt` failed (RFC 0006 §5):
 * `min(base_ms * 2^(attempt-1), max_ms)` with ±20% jitter; `fixed` waits `base_ms` every time.
 */
export function retryDelay(backoff: Backoff = DEFAULT_BACKOFF, attempt: number, random = Math.random): number {
  const base =
    backoff.strategy === 'fixed'
      ? backoff.base_ms
      : Math.min(backoff.base_ms * 2 ** Math.max(0, attempt - 1), backoff.max_ms ?? Number.POSITIVE_INFINITY)
  return Math.round(base * (0.8 + 0.4 * random()))
}

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A ULID (RFC 0006 §2): 48 bits of milliseconds then 80 random bits, Crockford base32, sortable by time. */
export function ulid(now = Date.now()): string {
  let time = ''
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = ULID_ALPHABET[t % 32] + time
  let random = ''
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) random += ULID_ALPHABET[byte & 31]
  return time + random
}
