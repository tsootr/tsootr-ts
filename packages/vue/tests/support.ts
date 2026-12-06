import { Application, Logger } from '@tsootr/core'
import { HttpKernel, HttpProvider, type RouteRegistrar, Router } from '@tsootr/http'
import { registerVueLoader, Views, VueProvider } from '../src'
import type { BuildOptions, BuildResult } from '../src/build-entry'

export const FIXTURE = `${import.meta.dir}/fixture`
// its node_modules links (@tsootr/vue, @acme/ui) are made by the test preload, scripts/test-env.ts
registerVueLoader(FIXTURE)

/**
 * Import a fixture `.vue` file (after the loader is registered): `views/…` and `components/…` of the `trips` module,
 * or a path from the app root (`ui/layouts/default`).
 */
export const load = async (path: string) =>
  (await import(`${FIXTURE}/${/^(views|components)\//.test(path) ? `modules/trips/${path}` : path}.vue`)).default

/** The fixture app (Vue + HTTP), with routes, started. */
export async function vueApp(routes: (r: RouteRegistrar) => void = () => {}, configs: Record<string, unknown> = {}) {
  const app = new Application({
    root: FIXTURE,
    configs: {
      app: { env: 'test', key: 'k'.repeat(32), url: 'https://example.test' },
      i18n: { locales: ['en', 'fr'], default: 'en' },
      ...configs,
    },
  })
  app.useProviders([HttpProvider, VueProvider])
  app.singleton(Logger, () => Logger.null())
  await app.start()
  // the fixture's routes are the trips module's: r.pages('x') reads modules/trips/views/x
  app.resolve(Router).load(routes, { module: 'trips' })
  const kernel = app.resolve(HttpKernel)
  kernel.compile()
  const call = (path: string, init?: RequestInit) =>
    kernel.handle(new Request(`https://example.test${path}`, init), { ip: '127.0.0.1' })
  const views = app.resolve(Views)
  return { app, call, views }
}

/**
 * Run the asset build in a child process. Under `bun test` (1.3.14), a second Bun.build in the same process fails
 * with "Unexpected reading file" on a source the test process has already loaded; `tsootr build` and `tsootr dev`
 * run under `bun run`, where it works (docs/open-questions.md).
 */
export async function build(options: Omit<BuildOptions, 'root'> = {}): Promise<BuildResult> {
  const script = `import { buildAssets } from ${JSON.stringify(`${import.meta.dir}/../src/build-entry.ts`)}
const r = await buildAssets({ ...${JSON.stringify(options)}, root: ${JSON.stringify(FIXTURE)} })
console.log(JSON.stringify(r))`
  const proc = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0)
    throw new Error(
      err
        .trim()
        .split('\n')
        .find((l) => l.startsWith('error:'))
        ?.slice(7) ?? err,
    )
  return JSON.parse(out.trim().split('\n').at(-1) as string) as BuildResult
}
