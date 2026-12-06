import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Application, EnvError } from '@tsootr/core'
import { CliKernel, EXIT, envFlag } from './kernel'

/** The app root: the nearest folder, from `from` up, with `tsootr.toml` or `main.ts`. */
export function findRoot(from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'tsootr.toml')) || existsSync(join(dir, 'main.ts'))) return dir
    if (dirname(dir) === dir) return undefined
  }
}

/** What `main.ts` exports (RFC 0002): `createApp()`, or a default function that builds the `Application`. */
type MainModule = {
  createApp?: () => Application | Promise<Application>
  default?: () => Application | Promise<Application>
}

/**
 * Build the kernel for `argv`: apply `--env` (RFC 0009 §4), load the env files, then build the app from `main.ts`.
 * Outside an app, only the commands that need none work (`list`, `make:module`…). A configuration error
 * (`EnvError`) is printed and returned as exit code 3.
 */
export async function createCli(options: {
  root: string | undefined
  argv: readonly string[]
  loadEnv?: (root: string) => unknown
}): Promise<{ app: Application; kernel: CliKernel } | number> {
  const env = envFlag(options.argv)
  if (env) process.env.TSOOTR_ENV = env
  else if (options.argv[0] === 'test') process.env.TSOOTR_ENV ??= 'test'
  const root = options.root ?? process.cwd()
  options.loadEnv?.(root)
  let app: Application
  try {
    const main = join(root, 'main.ts')
    if (options.root && existsSync(main)) {
      await registerVue(root)
      const mod = (await import(main)) as MainModule
      const create = mod.createApp ?? mod.default
      if (typeof create !== 'function') {
        process.stderr.write('✗ main.ts must export createApp() (or a default function) returning the Application\n')
        return EXIT.config
      }
      app = await create()
    } else app = new Application({ root })
  } catch (error) {
    // an EnvError's message is already headed "✖ Invalid environment"
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(error instanceof EnvError ? `${message}\n` : `✗ ${message}\n`)
    return error instanceof EnvError ? EXIT.config : EXIT.failure
  }
  return { app, kernel: new CliKernel(app) }
}

/**
 * An app with @tsootr/vue imports `.vue` files from its modules (routes → handlers → views) as soon as `main.ts`
 * loads, before any provider runs: teach Bun to load them first. Detected at runtime (an optional integration).
 */
async function registerVue(root: string): Promise<void> {
  let entry: string
  try {
    entry = Bun.resolveSync('@tsootr/vue', root)
  } catch {
    return
  }
  const vue = (await import(entry)) as { registerVueLoader?: (root: string) => void }
  vue.registerVueLoader?.(root)
}
