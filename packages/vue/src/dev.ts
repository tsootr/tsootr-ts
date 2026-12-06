import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { type Application, Logger } from '@tsootr/core'
import { HttpKernel, type RouteRegistrar, Router } from '@tsootr/http'
import type { BunPlugin } from 'bun'
import { parse } from 'vue/compiler-sfc'
import { type BuildOptions, buildAssets, vuePlugins } from './build'
import { componentId } from './compiler'
import { refreshComponentStyles, reloadComponent } from './loader'

const LIVE = '/__tsootr/live'
let state: { hmr: boolean } | undefined
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()

/** The live endpoint and whether HMR is on, when `tsootr dev` runs (TSOOTR_DEV=1); else undefined. */
export const liveConfig = () => (state ? { url: LIVE, hmr: state.hmr } : undefined)

function broadcast(event: 'reload' | 'css' | 'vue', data: object = {}): void {
  const chunk = new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  for (const c of clients) {
    try {
      c.enqueue(chunk)
    } catch {
      clients.delete(c)
    }
  }
}

/** What a `.vue` change touched: the script (remount), the template only (re-render, state kept) or the styles. */
type Kind = 'reload' | 'rerender' | 'style' | 'none'
type Parts = { script: string; template: string; style: string }

function sfcParts(file: string): Parts | undefined {
  try {
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    const scoped = descriptor.styles.some((s) => s.scoped)
    return {
      // `scoped` changes the scope id the template is compiled with
      script: [descriptor.script?.content, descriptor.scriptSetup?.content, descriptor.scriptSetup?.lang, scoped].join(
        '\0',
      ),
      template: descriptor.template?.content ?? '',
      style: descriptor.styles.map((s) => `${s.lang}\0${s.scoped}\0${s.content}`).join('\0'),
    }
  } catch {
    return undefined
  }
}

const vueFiles = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((f) => {
        const p = join(dir, f)
        return statSync(p).isDirectory() ? vueFiles(p) : f.endsWith('.vue') ? [p] : []
      })

/**
 * Hot module for one changed `.vue` file: the component alone, with `vue` and `@tsootr/vue` taken from the page
 * (`client/hmr.ts`) and the components it imports taken from the page's registry when they are loaded there.
 */
async function buildHot(file: string, options: BuildOptions, n: number): Promise<string> {
  const { root } = options
  const outdir = join(root, options.outdir ?? 'public/build', 'hmr')
  const publicPath = `${options.publicPath ?? '/build/'}hmr/`
  const globals: Record<string, string[]> = {
    vue: Object.keys(await import('vue')),
    // by URL: a static path would pull the browser entry into apps' server type-check
    '@tsootr/vue': Object.keys(await import(new URL('./client/index.ts', import.meta.url).href)),
  }
  const shared: BunPlugin = {
    name: 'tsootr-hot',
    setup(build) {
      build.onResolve({ filter: /^(vue|@tsootr\/vue)$/ }, (args) => ({ path: args.path, namespace: 'tsootr-global' }))
      build.onLoad({ filter: /.*/, namespace: 'tsootr-global' }, ({ path }) => ({
        contents: [
          `const m = globalThis.__tsootr_hmr[${JSON.stringify(path)}]`,
          `export const { ${(globals[path] ?? []).filter((k) => k !== 'default' && /^[A-Za-z_$][\w$]*$/.test(k)).join(', ')} } = m`,
        ].join('\n'),
        loader: 'js',
      }))
      // components imported by the changed one: the page's definition when it has one (so their instances are kept)
      build.onResolve({ filter: /\.vue$/ }, (args) => {
        if (args.kind.startsWith('entry-point') || args.namespace === 'tsootr-live') return undefined
        const path = args.path.startsWith('@/')
          ? Bun.resolveSync(join(root, args.path.slice(2)), root)
          : Bun.resolveSync(args.path, dirname(args.importer))
        return { path, namespace: 'tsootr-live' }
      })
      build.onLoad({ filter: /.*/, namespace: 'tsootr-live' }, ({ path }) => ({
        contents: `import fresh from ${JSON.stringify(path)}\nexport default globalThis.__tsootr_components?.[${JSON.stringify(componentId(path, root))}] ?? fresh`,
        loader: 'js',
      }))
      build.onResolve({ filter: /\.vue$/, namespace: 'tsootr-live' }, (args) => ({ path: args.path }))
    },
  }
  const result = await Bun.build({
    entrypoints: [file],
    root,
    outdir,
    target: 'browser',
    format: 'esm',
    conditions: ['browser'],
    naming: `[name]-${n}.[ext]`,
    define: { 'process.env.NODE_ENV': '"development"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false' },
    plugins: [shared, ...vuePlugins(root, true)],
    throw: false,
  })
  const out = result.outputs.find((o) => o.kind === 'entry-point')
  if (!result.success || !out) throw new AggregateError(result.logs, `Hot update of ${relative(root, file)} failed`)
  return publicPath + relative(outdir, out.path).replace(/\\/g, '/')
}

/**
 * Development: build the assets now, rebuild when `modules/` or `ui/` change, and tell open pages (SSE):
 * - a `.vue` file: patch the server's copy (pages render the new template), then hot-update the islands that use it
 *   (`hmr`), else reload the pages that rendered it;
 * - a stylesheet: swap the stylesheets and the component styles that `@use` it;
 * - anything else in `ui/` (client `.ts`, images…): reload.
 * Server code (`.ts` in `modules/`, `config/`, `main.ts`) restarts the process (`bun --watch`); pages reconnect and
 * reload.
 */
export async function startDev(app: Application, options: BuildOptions & { hmr?: boolean }): Promise<() => void> {
  const hmr = options.hmr ?? true
  state = { hmr }
  const log = app.resolve(Logger)
  const dirs = [join(app.rootDir, 'modules'), join(app.rootDir, 'ui')].filter((d) => existsSync(d))
  const known = new Map<string, Parts | undefined>()
  for (const f of dirs.flatMap(vueFiles)) known.set(f, sfcParts(f))
  let hot = 0

  const build = async () => {
    const { ms } = await buildAssets(options)
    log.info('vue.assets_built', { ms })
  }

  const updateVue = async (file: string): Promise<boolean> => {
    if (!existsSync(file)) return false
    const before = known.get(file)
    const after = sfcParts(file)
    const kind: Kind =
      !before || !after || before.script !== after.script
        ? 'reload'
        : before.template !== after.template
          ? 'rerender'
          : before.style !== after.style
            ? 'style'
            : 'none'
    if (kind === 'none') return true
    const server = await reloadComponent(file)
    const id = server?.id ?? componentId(file, app.rootDir)
    const url = hmr && kind !== 'style' ? await buildHot(file, options, ++hot) : undefined
    // only once it worked: a save caught half-written fails, and the next event must not look like "no change"
    known.set(file, after)
    broadcast('vue', { id, kind, ...(url ? { url } : {}), ...(server ? { css: server.css } : {}) })
    log.info('vue.hot_update', {
      component: id,
      kind: url ? kind : 'reload',
      server: server ? 'recompiled' : 'not loaded',
    })
    return true
  }

  /** `r.pages()`: a page file added, removed or moved changes the routes; the kernel rebuilds them (no restart). */
  const reroute = () => {
    if (!app.has(HttpKernel) || !app.resolve(Router).pageSets.length) return
    try {
      app.resolve(HttpKernel).compile()
      log.info('vue.pages_rescanned', { routes: app.resolve(Router).routes.filter((r) => r.meta.page).length })
    } catch (error) {
      log.error('vue.pages_failed', { error })
    }
  }

  const flush = async (changed: Set<string>, folders: boolean) => {
    const files = [...changed]
    const vue = files.filter((f) => f.endsWith('.vue'))
    const styles = files.filter((f) => /\.s?css$/.test(f))
    const other = files.filter((f) => !vue.includes(f) && !styles.includes(f))
    // new or deleted components (and moved folders) may be pages: their routes change
    const added = vue.filter((f) => existsSync(f) && !known.has(f))
    const removed = vue.filter((f) => !existsSync(f) && known.has(f))
    for (const f of removed) known.delete(f)
    if (added.length || removed.length || folders) reroute()
    if (!files.length) {
      if (folders) broadcast('reload') // only folders moved: nothing to rebuild
      return
    }
    try {
      await build()
      // every changed component is recompiled on the server, even when the pages reload anyway
      let reload = other.length > 0
      for (const f of vue) if (!(await updateVue(f))) reload = true
      if (reload) return broadcast('reload')
      if (styles.length) broadcast('css', { styles: refreshComponentStyles(known.keys()) })
    } catch (error) {
      log.error('vue.assets_failed', { error })
    }
  }

  try {
    await build()
  } catch (error) {
    log.error('vue.assets_failed', { error })
  }
  // a comment every few seconds keeps idle connections under Bun.serve's idle timeout (a drop would reload pages)
  const heartbeat = setInterval(() => {
    const ping = new TextEncoder().encode(': ping\n\n')
    for (const c of clients) {
      try {
        c.enqueue(ping)
      } catch {
        clients.delete(c)
      }
    }
  }, 5000)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = new Set<string>()
  let folders = false
  let running = Promise.resolve()
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const batch = pending
      const moved = folders
      pending = new Set()
      folders = false
      running = running.then(() => flush(batch, moved))
    }, 50)
  }
  const watchers = dirs.map((dir) =>
    watch(dir, { recursive: true }, (_event, file) => {
      const name = basename(String(file ?? ''))
      // editor swap and backup files
      if (name.startsWith('.') || name.endsWith('~')) return
      // a folder created, renamed or removed: page routes may change (its files send no event of their own)
      if (!extname(name)) {
        folders = true
        schedule()
        return
      }
      const path = join(dir, String(file))
      // a module's server code: `bun --watch` restarts the process, and pages reload when it is back
      if (dir.endsWith('/modules') && !/\.(vue|s?css)$/.test(name)) return
      pending.add(path)
      schedule()
    }),
  )
  return () => {
    clearInterval(heartbeat)
    clearTimeout(timer)
    for (const w of watchers) w.close()
    for (const c of clients) c.close()
    clients.clear()
    state = undefined
  }
}

/** The SSE route pages connect to. */
export function liveRoute(r: RouteRegistrar): void {
  r.get(LIVE, () => {
    let self: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        self = controller
        clients.add(controller)
        controller.enqueue(new TextEncoder().encode(': connected\n\n'))
      },
      cancel() {
        clients.delete(self)
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
  })
}
