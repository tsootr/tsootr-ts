/**
 * The package graph of Tsootr Kit TS: the single source of truth for
 * - scripts/check-graph.ts (package.json peers and source imports must match it)
 * - the publish order (topoOrder)
 *
 * Core only (docs/framework/03-ts-kit-plan.md). Extensions live in their own graph later.
 *
 * `requires`: @tsootr packages this package may import unconditionally (required peers).
 * `optional`: @tsootr packages it integrates with when present (optional peers, detected at runtime).
 * `externalPeers`: the only non-@tsootr packages allowed, always as peers.
 */
export type PackageSpec = {
  description: string
  /** The npm name, when it is not `@tsootr/<folder>` (create-tsootr: `bun create tsootr` needs that name). */
  npmName?: string
  requires: string[]
  optional?: string[]
  externalPeers?: Record<string, { range: string; optional?: boolean }>
}

export const graph: Record<string, PackageSpec> = {
  validation: {
    description: 'Schemas and validators: Standard Schema, JSON Schema export.',
    requires: [],
  },
  core: {
    description:
      'App, registry and @inject, providers, config and env, Context, events, logger, errors, i18n, Money, Clock.',
    requires: ['validation'],
  },
  http: {
    description: 'HTTP kernel on Bun.serve: router, middleware, Context helpers, sessions, CSRF, SSE, static files.',
    requires: ['core', 'validation'],
  },
  database: {
    description: 'PostgreSQL on Bun.sql: tables, query builder, sql tag, transactions, SQL-file migrations (RFC 0005).',
    requires: ['core'],
  },
  queue: {
    description: 'Jobs on Postgres (RFC 0006): after-commit dispatch, worker, scheduler, cron.',
    requires: ['core', 'database'],
  },
  cache: {
    description: 'Cache, locks and rate limits: Postgres driver by default, Redis driver optional.',
    requires: ['core', 'database'],
  },
  auth: {
    description: 'Sessions, API tokens, passwords, phone + OTP, policies.',
    requires: ['core', 'http', 'database'],
    optional: ['notification', 'cache'],
  },
  mail: {
    description: 'Mailer and messages; HTTP API and SMTP transports; previews.',
    requires: ['core'],
    optional: ['queue'],
  },
  notification: {
    description: 'Notifications over mail, SMS, WhatsApp and database channels.',
    requires: ['core'],
    optional: ['mail', 'queue', 'database'],
  },
  storage: {
    description: 'Disks: local and S3-compatible; signed URLs; upload type sniffing.',
    requires: ['core'],
    optional: ['http'],
  },
  telemetry: {
    description: 'OpenTelemetry traces, metrics and logs (OTLP/HTTP) for every kernel.',
    requires: ['core'],
    optional: ['http', 'database', 'queue'],
  },
  cli: {
    description: 'The kit CLI: RFC 0009 verbs, generators, dev supervisor.',
    requires: ['core'],
    optional: ['database', 'queue', 'http'],
  },
  testing: {
    description: 'Test kit: testApp(), HTTP assertions, database isolation, fakes, time travel.',
    requires: ['core'],
    optional: [
      'validation',
      'http',
      'database',
      'queue',
      'cache',
      'auth',
      'mail',
      'notification',
      'storage',
      'cli',
      'vue',
    ],
  },
  vue: {
    description: 'Views and islands (RFC 0012): Vue pages rendered on the server, components hydrated as islands.',
    requires: ['core', 'http', 'validation'],
    externalPeers: {
      vue: { range: '^3.5.0' },
      sass: { range: '^1.80.0', optional: true },
      'bun-plugin-tailwind': { range: '>=0.1.0', optional: true },
    },
  },
  // published last: it pins the version of everything above
  'create-tsootr': {
    description: 'Create a Tsootr Kit TS app: bun create tsootr <dir>.',
    npmName: 'create-tsootr',
    requires: [],
  },
}

/** Packages in dependency order (required + optional edges), for publishing. Throws on cycles. */
export function topoOrder(): string[] {
  const order: string[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (name: string, path: string[]) => {
    if (state.get(name) === 'done') return
    if (state.get(name) === 'visiting') throw new Error(`Cycle in package graph: ${[...path, name].join(' → ')}`)
    state.set(name, 'visiting')
    const spec = graph[name]
    if (!spec) throw new Error(`Unknown package in graph: ${name}`)
    for (const dep of [...spec.requires, ...(spec.optional ?? [])]) visit(dep, [...path, name])
    state.set(name, 'done')
    order.push(name)
  }
  for (const name of Object.keys(graph)) visit(name, [])
  return order
}

/** The npm name of a package folder. */
export const npmName = (name: string): string => graph[name]?.npmName ?? `@tsootr/${name}`
