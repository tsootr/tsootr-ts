# AGENTS.md

Instructions for people and AI coding agents working on this app.

- **Stack:** [Tsootr Kit TS](https://github.com/tsootr/tsootr-ts) on Bun and PostgreSQL. Run `bunx tsootr test` and `bunx tsc --noEmit` before finishing.
- **Modules:** a feature lives in `modules/<name>/`, one file (or folder) per role: `routes`, `handlers`, `schemas`, `tables`, `jobs`… A module uses another module only through that module's `index.ts`.
- **Explicit:** dependencies come from `ctx.get(X)` or `@inject(X)`. There are no globals. New modules, jobs and routes are listed (`modules/index.ts`, the module's `index.ts`), never discovered.
- **Database:** change the schema with a new SQL file in `modules/<name>/migrations/` (`bunx tsootr make:migration`). Never edit a migration that has run.
- **Config:** read the environment only in `config/env.ts`. Secrets go in the environment, never in `tsootr.toml`.
- **Generators:** prefer `bunx tsootr make:*` (see `bunx tsootr list`) to writing files by hand.
