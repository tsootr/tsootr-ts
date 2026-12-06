# Changelog

Every `@tsootr/*` package and `create-tsootr` share one version.

## 0.1.0

The first public release. Targets the Tsootr Spec 0 (draft), RFCs 0001–0012, and passes its conformance suite.

- **Core:**
  - `@tsootr/validation`, `@tsootr/core`, `@tsootr/http`, `@tsootr/database`;
  - `@tsootr/queue`, `@tsootr/cache`, `@tsootr/auth`, `@tsootr/mail`, `@tsootr/notification`, `@tsootr/storage`,
    `@tsootr/telemetry`;
  - `@tsootr/cli`, `@tsootr/testing`.
- **Views:** `@tsootr/vue`, for Vue pages rendered on the server and islands (RFC 0012).
- **Starters:** `bun create tsootr <dir> --template default|shop|booking|invoicing`.
