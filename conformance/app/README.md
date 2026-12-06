# Conformance reference app (TS kit)

The app the [conformance suite](../../../spec/conformance/README.md) drives: the `/_conformance/*` endpoints, the
three reference jobs and the `tsootr.toml` of the suite's contract. Its migrations are installed by the suite on each
run (`modules/conformance/migrations/`, git-ignored).

```bash
# from kit-ts, with docker compose up
DATABASE_URL=postgres://tsootr:tsootr@localhost:5432/tsootr bun run conformance
```
