# Changelog

Every `@tsootr/*` package and `create-tsootr` share one version.

## 0.1.1

- `tsootr build --static [--out dist]` (@tsootr/vue, RFC 0012 §8) renders the app's pages to files for a static host.
  It starts from the GET routes without parameters and `vue.static.paths`, then follows the internal links. It
  copies `public/` and writes `404.html`. A broken internal link fails the build.
- The health probes (`/_health`, `/health/*`) are in a `static: false` route group, so static builds leave them out.
- @tsootr/testing now type-checks in an app without @tsootr/database or @tsootr/queue installed.
- New apps keep their config in one file per namespace (`config/app.ts`, `config/database.ts`, `config/mail.ts`…),
  listed in `config/index.ts` (RFC 0003 §4), instead of one `config/index.ts`. `config/index.ts` also types
  `app.config()` paths now.
- Docs: the core README names `start()` and `static dependsOn`; no text mentions a `key:rotate` command, which does
  not exist; the database README says `db:diff` only shows the drift.

## 0.1.0

The first public release. Targets the Tsootr Spec 0 (draft), RFCs 0001–0012, and passes its conformance suite.

- **Core:**
  - `@tsootr/validation`, `@tsootr/core`, `@tsootr/http`, `@tsootr/database`;
  - `@tsootr/queue`, `@tsootr/cache`, `@tsootr/auth`, `@tsootr/mail`, `@tsootr/notification`, `@tsootr/storage`,
    `@tsootr/telemetry`;
  - `@tsootr/cli`, `@tsootr/testing`.
- **Views:** `@tsootr/vue`, for Vue pages rendered on the server and islands (RFC 0012).
- **Starters:** `bun create tsootr <dir> --template default|shop|booking|invoicing`.
