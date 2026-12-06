import { v } from '@tsootr/core'
import { Database, sql } from '@tsootr/database'
import { defineJob, type JobContext } from '@tsootr/queue'

/** Every run is recorded, so the suite can count them (table `conformance_runs`, a reference migration). */
const record = (ctx: JobContext, runId: string) =>
  ctx.get(Database).exec(sql`insert into conformance_runs (run_id, job, attempt)
    values (${runId}, ${ctx.job.name}, ${ctx.job.attempt})`)

/** Runs once and succeeds. */
export const echo = defineJob({
  name: 'conformance.echo',
  payload: v.object({ run_id: v.string() }),
  async handle(ctx, { run_id }) {
    await record(ctx, run_id)
  },
})

/** Fails its first `fail_times` attempts, then succeeds. Fixed backoff of 500 ms. */
export const flaky = defineJob({
  name: 'conformance.flaky',
  payload: v.object({ run_id: v.string(), fail_times: v.int().min(0) }),
  maxAttempts: 5,
  backoff: { strategy: 'fixed', base_ms: 500 },
  async handle(ctx, { run_id, fail_times }) {
    await record(ctx, run_id)
    if (ctx.job.attempt <= fail_times) throw new Error(`conformance.flaky fails attempt ${ctx.job.attempt}`)
  },
})

/** Always fails; two attempts. */
export const broken = defineJob({
  name: 'conformance.broken',
  payload: v.object({ run_id: v.string() }),
  maxAttempts: 2,
  backoff: { strategy: 'fixed', base_ms: 0 },
  async handle(ctx, { run_id }) {
    await record(ctx, run_id)
    throw new Error('conformance.broken always fails')
  },
})
