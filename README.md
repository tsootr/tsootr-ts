# Tsootr Kit TS

The TypeScript (Bun) kit of the Tsootr framework family. It implements the [Tsootr Spec](../spec/README.md) and follows [The Tsootr Way](../docs/framework/00-the-tsootr-way.md).

> Status: **M1 skeleton.** The packages are placeholders. See the [build plan](../docs/framework/03-ts-kit-plan.md).

## Packages (core)
| Package | Milestone |
|---|---|
| `@tsootr/validation`, `@tsootr/core`, `@tsootr/http`, `@tsootr/database` | M2 |
| `@tsootr/queue`, `@tsootr/cache`, `@tsootr/auth`, `@tsootr/mail`, `@tsootr/notification`, `@tsootr/storage`, `@tsootr/telemetry` | M3 |
| `@tsootr/cli`, `@tsootr/testing`, `create-tsootr` | M4 |

The allowed dependencies between packages are defined in `scripts/package-graph.ts` and enforced by `bun run check:graph`. Packages have **no runtime dependencies**, only peers.

## Development
```sh
bun install
docker compose up -d      # Postgres (pgvector), Mailpit, S3 (RustFS)
bun run check             # lint, typecheck, graph, tests
```
