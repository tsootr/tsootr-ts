import { describe, expect, test } from 'bun:test'
import { v } from '@tsootr/core'
import { checkJobName, defineJob, JOB_NAME, Queue, retryDelay, ulid } from '../src'

describe('RFC 0006 §2: the envelope', () => {
  test('ids are ULIDs (the schema pattern), sortable by time', () => {
    const a = ulid(Date.parse('2026-12-06T10:00:00Z'))
    const b = ulid(Date.parse('2026-12-06T10:00:01Z'))
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(a < b).toBe(true)
  })

  test('job names are <module>.<verb_noun>, never class names', () => {
    expect(JOB_NAME.test('invoices.send_reminder')).toBe(true)
    expect(() => checkJobName('SendReminderJob')).toThrow(/<module>\.<verb_noun>/)
    expect(() => defineJob({ name: 'invoices', handle() {} })).toThrow(/RFC 0006/)
    expect(() => defineJob({ name: 'invoices.send', queue: 'Bad Queue', handle() {} })).toThrow(/Queue name/)
  })

  test('the envelope has every required field, snake_case, and checks the payload', () => {
    const job = defineJob({ name: 'invoices.send_reminder', payload: v.object({ id: v.string() }), handle() {} })
    const e = new Queue(undefined as never).envelope(job, { id: 'inv_1' }, { delay: '1m', uniqueKey: 'k' })
    expect(e).toMatchObject({
      spec: 'tsootr.job/1',
      name: 'invoices.send_reminder',
      queue: 'default',
      payload: { id: 'inv_1' },
      attempt: 0,
      max_attempts: 3,
      backoff: { strategy: 'exponential', base_ms: 5000, max_ms: 600000 },
      timeout_ms: 60000,
      unique_key: 'k',
      meta: { origin: 'ts' },
    })
    expect(Date.parse(e.available_at) - Date.parse(e.created_at)).toBe(60_000)
    expect(() => new Queue(undefined as never).envelope(job, { id: 1 } as never)).toThrow()
  })
})

describe('RFC 0006 §5: retry delay', () => {
  test('exponential: base × 2^(attempt-1), capped, ±20% jitter', () => {
    const b = { strategy: 'exponential' as const, base_ms: 1000, max_ms: 5000 }
    expect([1, 2, 3, 4].map((n) => retryDelay(b, n, () => 0.5))).toEqual([1000, 2000, 4000, 5000])
    expect(retryDelay(b, 1, () => 0)).toBe(800)
    expect(retryDelay(b, 1, () => 1)).toBe(1200)
  })

  test('fixed: base every time', () => {
    expect(retryDelay({ strategy: 'fixed', base_ms: 300 }, 7, () => 0.5)).toBe(300)
  })
})
