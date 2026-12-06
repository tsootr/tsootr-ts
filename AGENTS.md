# AGENTS.md

Instructions for anyone writing code in this repository, people and AI coding agents alike.

## What this is
Tsootr Kit TS is the Bun kit of the Tsootr framework family, published as `@tsootr/*` (`packages/*`).
- Contract: [`../spec`](../spec/README.md) (RFCs). Philosophy: [The Tsootr Way](../docs/framework/00-the-tsootr-way.md).
- Plan and current milestone: [TS Kit plan](../docs/framework/03-ts-kit-plan.md).

## Commands
```bash
bun install
docker compose up -d      # postgres :5432, mailpit :1025/:8025, s3 :9000
bun run check             # lint + typecheck + package graph + tests; must pass before finishing
bun test packages/<name>  # one package
```

## Rules
1. **Follow the spec.** Behaviour defined in an RFC is binding. If the code needs to differ, change the RFC in the same change and explain why.
2. **Explicit, not magic.** No globals, facades or static shortcuts. Dependencies come from `ctx.get(X)` or `@inject`.
3. **Package graph.** Import only the `@tsootr/*` packages allowed in `scripts/package-graph.ts`. No deep imports, no runtime dependencies.
   - An optional peer may be missing from an app, and apps type-check the packages' source. Load it with a dynamic import, and put `// @ts-ignore: optional peer` on the line above each import of it, which makes its types `any` when it is not installed. `check:graph` enforces this, and `bun scripts/release.ts smoke` proves it.
4. **Document well, but not too much.** Generated code included:
   - Every export gets a doc comment: one sentence on what it does (and why, if useful).
   - Document parameters, returns and errors only when the types don't already say it. Add a short example on a package's main entry points.
   - Comment the *why* in function bodies, and cite RFCs and ADRs (`// RFC 0005 §5`).
   - No comments that restate the code, no banners, no commented-out code.
   - Update the package README when its public API changes.
5. **Size budgets are flexible.** See [Size budgets](../docs/framework/03-ts-kit-plan.md#size-budgets). Going over is fine: report the package size in your summary or PR, and explain why. Far over (about 1.5×) means simplify or split. Never squeeze code to save lines.
6. **Tests with code.** Each behaviour and each RFC conformance point gets a test. Integration tests run against the docker compose services.
7. **Porting from cslug** (`/run/media/liva/storage/Projects/cslug/src`): port the code and its tests together, then apply the redesign list in the plan. Don't carry over Laravel idioms.
