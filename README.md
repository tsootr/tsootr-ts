# Tsootr Kit TS

The TypeScript kit of the Tsootr framework family, for [Bun](https://bun.sh). It implements the
[Tsootr Spec](https://github.com/tsootr/tsootr-spec) and passes its conformance suite.

```bash
bun create tsootr my-app                       # a todo list; or --template shop | booking | invoicing
cd my-app && docker compose up -d && bunx tsootr db:migrate && bunx tsootr dev
```

What you get:
- **One Postgres for everything:** data, the queue, the cache, locks, sessions and rate limits. Redis is optional.
- **Feature modules:** each one holds its routes, handlers, tables, plain SQL migrations, jobs and views
  (`modules/<name>/`).
- **Explicit code:** no globals, facades or magic. Dependencies come from `ctx.get(X)` or `@inject`.
- **Pages rendered on the server with Vue,** plus islands that hydrate only where they are needed. Forms work without
  JavaScript.
- **Built for the markets Tsootr serves:** exact `Money` in minor units, phone numbers, time zones, SMS and WhatsApp
  notifications, French and English messages.
- **Observable from the start:** OpenTelemetry traces, metrics and logs.

> **0.x:** the API may still change between minor versions. Pin an exact version (`create-tsootr` does).

## Packages
| Package | |
|---|---|
| [`@tsootr/validation`](packages/validation) | Schemas and validators (Standard Schema, JSON Schema) |
| [`@tsootr/core`](packages/core) | Application, providers, container, Context, config, Clock, Money, events, logger, i18n |
| [`@tsootr/http`](packages/http) | Routes, handlers, sessions, CSRF, signed URLs, errors (RFC 9457) |
| [`@tsootr/database`](packages/database) | PostgreSQL on Bun.sql: tables, queries, repositories, SQL migrations |
| [`@tsootr/queue`](packages/queue) | Jobs and the scheduler, on Postgres |
| [`@tsootr/cache`](packages/cache) | Cache, locks and rate limits (Postgres or Redis) |
| [`@tsootr/auth`](packages/auth) | Sessions, API tokens, passwords, phone + OTP, policies |
| [`@tsootr/mail`](packages/mail) | Mail over SMTP or an HTTP API, with previews |
| [`@tsootr/notification`](packages/notification) | Notifications by mail, SMS, WhatsApp or in the app |
| [`@tsootr/storage`](packages/storage) | Local and S3-compatible disks, signed URLs |
| [`@tsootr/telemetry`](packages/telemetry) | OpenTelemetry (OTLP/HTTP) |
| [`@tsootr/vue`](packages/vue) | Views and islands (RFC 0012), the asset build |
| [`@tsootr/cli`](packages/cli) | `tsootr`: dev, serve, migrations, workers, generators |
| [`@tsootr/testing`](packages/testing) | `testApp()`, HTTP assertions, fakes, time travel |
| [`create-tsootr`](packages/create-tsootr) | `bun create tsootr` and the starters |

The packages have no runtime dependencies, only peers. Their allowed dependencies on each other are listed in
`scripts/package-graph.ts`, and `bun run check:graph` enforces them.

## Development
```sh
bun install
docker compose up -d      # Postgres (pgvector), Mailpit, S3 (RustFS)
bun run check             # lint, typecheck, graph, tests
bun run conformance       # the spec's conformance suite (needs ../spec, or TSOOTR_SPEC_DIR)
```

See [AGENTS.md](AGENTS.md) for the conventions.

## Releasing
Every package has the same version, and they are published together:
1. `bun scripts/release.ts version 0.2.0`, then update `CHANGELOG.md` and commit.
2. `bun scripts/release.ts pack && bun scripts/release.ts smoke` (optional, locally): this packs the tarballs into
   `dist/`, then creates every starter from them and runs its tests.
3. Push the tag `v0.2.0`. The release workflow checks, packs, smoke-tests and publishes to npm with provenance. It
   needs the `NPM_TOKEN` secret in the `npm` environment.
