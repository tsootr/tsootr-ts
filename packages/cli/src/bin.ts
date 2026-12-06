#!/usr/bin/env -S bun --no-env-file
/**
 * The kit CLI (`tsootr`, RFC 0009). Bun's own .env loading is off: `loadEnvFiles` applies RFC 0003 §2 instead
 * (`.env`, `.env.<TSOOTR_ENV>`, the process environment wins; nothing in production).
 */
import { loadEnvFiles } from '@tsootr/core'
import { createCli, findRoot } from './main'

const argv = process.argv.slice(2)
const root = findRoot(process.cwd())
const cli = await createCli({ root, argv, loadEnv: loadEnvFiles })
if (typeof cli === 'number') process.exit(cli)
const { kernel } = cli
// a short command interrupted with Ctrl-C exits 130 (RFC 0009 §4); long-running ones shut down cleanly instead
const interrupted = () => {
  if (!kernel.keepAlive) process.exit(130)
}
process.once('SIGINT', interrupted)
const code = await kernel.run(argv)
if (!kernel.keepAlive) {
  process.off('SIGINT', interrupted)
  process.exit(code)
}
