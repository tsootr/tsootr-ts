/**
 * Preloaded by `bun test` (bunfig.toml): the kit's own tests run in the `test` environment, as `tsootr test` runs an
 * app's (RFC 0003). An explicit TSOOTR_ENV still wins.
 */
process.env.TSOOTR_ENV ??= 'test'
