/**
 * The asset build (`tsootr build`, `tsootr dev`): `Bun.build` for the browser with tsootr's plugins. Entries are
 * the app's client entries plus **one entry per island component**, so each island is its own chunk and the
 * manifest maps island ids to chunk URLs. Vue itself becomes a shared chunk.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { BunPlugin } from 'bun'
import { parse } from 'vue/compiler-sfc'
import { compileScss, componentId, SfcCache } from './compiler'
import { type VuePackage, vuePackages } from './packages'
import type { AssetManifest } from './render'

export type BuildOptions = {
  root: string
  /** Client entries by name (default `{ client: 'ui/client.ts' }`). */
  entries?: Record<string, string>
  /** Development: readable output, source maps, Vue warnings; stable file names, versioned by `?v=<hash>`. */
  dev?: boolean
  tailwind?: boolean
  /** Default `public/build`, served at `/build`. */
  outdir?: string
  publicPath?: string
}

export type BuildResult = { manifest: AssetManifest; ms: number; files: string[] }

const vueFiles = (dir: string): string[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((f) => {
        const p = join(dir, f)
        return statSync(p).isDirectory() ? vueFiles(p) : f.endsWith('.vue') ? [p] : []
      })

type Node = {
  type: number
  tag?: string
  tagType?: number
  props?: { type: number; name: string }[]
  children?: Node[]
}

/**
 * Component files used with `hydrate` anywhere under `modules/` and `ui/` and in the view folders of Vue packages,
 * resolved through the importing file's imports: a default import of a `.vue` file (relative or `@/…`), or a named
 * import from a package that lists the name in its `tsootr.components`.
 */
export function findIslands(root: string, packages: VuePackage[] = vuePackages(root)): string[] {
  const found = new Set<string>()
  const dirs = [join(root, 'modules'), join(root, 'ui'), ...packages.flatMap((p) => (p.views ? [p.views] : []))]
  for (const file of dirs.flatMap(vueFiles)) {
    const source = readFileSync(file, 'utf8')
    if (!source.includes('hydrate')) continue
    const { descriptor } = parse(source, { filename: file })
    const tags = new Set<string>()
    const visit = (nodes: Node[] = []) => {
      for (const n of nodes) {
        if (n.type === 1 && n.tagType === 1 && n.tag && n.props?.some((p) => p.type === 6 && p.name === 'hydrate'))
          tags.add(n.tag)
        visit(n.children)
      }
    }
    visit((descriptor.template?.ast as Node | undefined)?.children)
    const script = `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}`
    for (const tag of tags) {
      const pascal = tag.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())
      const spec = new RegExp(`import\\s+${pascal}\\s+from\\s+['"]([^'"]+\\.vue)['"]`).exec(script)?.[1]
      const named = spec ? undefined : namedImport(script, pascal, packages)
      if (!spec && !named)
        throw new Error(
          `${relative(root, file)}: <${tag} hydrate> must be imported from a .vue file in this component, or by name from a package that lists it in package.json "tsootr.components"`,
        )
      if (named) found.add(named)
      else if (spec) found.add(Bun.resolveSync(spec.startsWith('@/') ? join(root, spec.slice(2)) : spec, dirname(file)))
    }
  }
  return [...found].sort()
}

/** `import { LineChart } from '@tsootr/vue-components'` (or `{ LineChart as Chart }`): the package's `.vue` file. */
function namedImport(script: string, local: string, packages: VuePackage[]): string | undefined {
  for (const m of script.matchAll(/import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const pkg = packages.find((p) => p.name === m[2])
    if (!pkg) continue
    for (const part of (m[1] as string).split(',')) {
      const [exported, alias] = part.trim().split(/\s+as\s+/)
      if ((alias ?? exported) === local && exported && pkg.components[exported]) return pkg.components[exported]
    }
  }
  return undefined
}

/** `@/…` → the app root in imports (`@/ui/layouts/default.vue`). */
export const aliasPlugin = (root: string): BunPlugin => ({
  name: 'tsootr-alias',
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync(join(root, args.path.slice(2)), root) }))
  },
})

/** The `.vue` (client output) and `.scss` plugins, after the `@/` alias. */
export function vuePlugins(root: string, dev: boolean): BunPlugin[] {
  const cache = new SfcCache()
  return [
    aliasPlugin(root),
    {
      name: 'tsootr-vue-client',
      setup(build) {
        // the component CSS is rendered into the page by the server, so the client build only needs the code
        build.onLoad({ filter: /\.vue$/ }, ({ path }) => ({
          contents: cache.get(path, { root, ssr: false, production: !dev }).code,
          loader: 'ts',
        }))
      },
    },
    {
      name: 'tsootr-scss',
      setup(build) {
        build.onLoad({ filter: /\.scss$/ }, ({ path }) => ({
          contents: compileScss(readFileSync(path, 'utf8'), path, root),
          loader: 'css',
        }))
      },
    },
  ]
}

/** Where entries for files outside the app are written during a build (no dot: outputs keep the path). */
const STUB_DIR = 'tsootr-build-entries'

/** Build the client entries, the islands and the packages' runtimes; write `manifest.json`. */
export async function buildAssets(options: BuildOptions): Promise<BuildResult> {
  const started = performance.now()
  const { root } = options
  const dev = options.dev ?? false
  const outdir = join(root, options.outdir ?? 'public/build')
  const publicPath = options.publicPath ?? '/build/'
  const entries = options.entries ?? { client: 'ui/client.ts' }
  const packages = vuePackages(root)
  const islands = findIslands(root, packages)
  const runtimes = packages.filter((p) => p.runtime)
  const plugins = vuePlugins(root, dev)
  if (options.tailwind) {
    const tailwind = (await import(Bun.resolveSync('bun-plugin-tailwind', root))).default as BunPlugin
    plugins.push(tailwind)
  }
  const entryFiles = Object.values(entries).map((e) => join(root, e))
  for (const e of entryFiles) if (!existsSync(e)) throw new Error(`Asset entry ${relative(root, e)} does not exist`)

  rmSync(outdir, { recursive: true, force: true })
  // a file outside the app (a workspace package, linked) is built through a small entry written inside it: Bun names
  // outputs by their path under `root`. Removed after the build.
  const stubs = join(root, STUB_DIR)
  rmSync(stubs, { recursive: true, force: true })
  const realRoot = realpathSync(root)
  const entryOf = (file: string, name: string, code: string) => {
    if (realpathSync(file).startsWith(`${realRoot}/`)) return file
    mkdirSync(stubs, { recursive: true })
    const stub = join(stubs, `${name.replace(/[^a-zA-Z0-9-]+/g, '_')}.ts`)
    writeFileSync(stub, code)
    return stub
  }
  const islandEntries = islands.map((f) =>
    entryOf(f, componentId(f, root), `export { default } from ${JSON.stringify(f)}\n`),
  )
  const runtimeEntries = runtimes.map((p) =>
    entryOf(p.runtime as string, `runtime-${p.name}`, `import ${JSON.stringify(p.runtime)}\n`),
  )
  let result: Awaited<ReturnType<typeof Bun.build>>
  try {
    result = await Bun.build({
      entrypoints: [...entryFiles, ...islandEntries, ...runtimeEntries],
      root,
      outdir,
      target: 'browser',
      format: 'esm',
      splitting: true,
      minify: !dev,
      sourcemap: dev ? 'linked' : 'none',
      conditions: ['browser'],
      // no publicPath: Bun would prefix it to relative chunk paths (/build/../chunks/…); relative imports resolve
      // correctly from wherever the entry is served
      naming: dev
        ? { entry: '[dir]/[name].[ext]', chunk: 'chunks/[name]-[hash].[ext]', asset: 'assets/[name]-[hash].[ext]' }
        : {
            entry: '[dir]/[name]-[hash].[ext]',
            chunk: 'chunks/[name]-[hash].[ext]',
            asset: 'assets/[name]-[hash].[ext]',
          },
      define: {
        'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'),
        __VUE_OPTIONS_API__: 'true',
        __VUE_PROD_DEVTOOLS__: 'false',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: dev ? 'true' : 'false',
      },
      plugins,
      // report the errors ourselves: with `throw`, Bun only says "Bundle failed"
      throw: false,
    })
  } finally {
    rmSync(stubs, { recursive: true, force: true })
  }
  if (!result.success)
    throw new AggregateError(
      result.logs,
      `Asset build failed:\n${result.logs
        .map((l) => {
          // ResolveMessage.referrer: the file that made the import (a server module reaching a browser bundle)
          const where = (l as { referrer?: string }).referrer || l.position?.file
          return `${l.message}${where ? ` (in ${relative(root, where)}${l.position?.line ? `:${l.position.line}` : ''})` : ''}`
        })
        .join('\n')}`,
    )

  // map outputs back to their entry: "modules/trips/components/day-card-1a2b3c4d.js" → "modules/trips/components/day-card"
  const stem = (file: string) =>
    relative(outdir, file)
      .replace(/\\/g, '/')
      .replace(dev ? /\.(js|css)$/ : /-[a-z0-9]{8}\.(js|css)$/, '')
  // dev names are stable (no hash): a `?v=` of the content keeps browsers and CDNs from serving a stale copy
  const version = (file: string) =>
    dev ? `?v=${(Bun.hash(readFileSync(file)) as bigint).toString(36).slice(0, 8)}` : ''
  const url = (file: string) => publicPath + relative(outdir, file).replace(/\\/g, '/') + version(file)
  const byStem = new Map<string, { js?: string; css: string[] }>()
  for (const out of result.outputs) {
    if (out.kind !== 'entry-point' && !(out.kind === 'asset' && out.path.endsWith('.css'))) continue
    const s = stem(out.path)
    const item = byStem.get(s) ?? { css: [] }
    if (out.path.endsWith('.css')) item.css.push(url(out.path))
    else if (out.path.endsWith('.js')) item.js = url(out.path)
    byStem.set(s, item)
  }
  const runtimeUrls: Record<string, string> = {}
  const manifest: AssetManifest = { entries: {}, islands: {}, runtimes: runtimeUrls }
  for (const [name, entry] of Object.entries(entries)) {
    const item = byStem.get(entry.replace(/\.[jt]sx?$/, ''))
    manifest.entries[name] = { js: item?.js, css: item?.css ?? [] }
  }
  const entryStem = (file: string) =>
    relative(root, file)
      .replace(/\\/g, '/')
      .replace(/\.(vue|[jt]sx?)$/, '')
  islands.forEach((island, i) => {
    const js = byStem.get(entryStem(islandEntries[i] as string))?.js
    if (js) manifest.islands[componentId(island, root)] = js
  })
  runtimes.forEach((pkg, i) => {
    const js = byStem.get(entryStem(runtimeEntries[i] as string))?.js
    if (js) runtimeUrls[pkg.name] = js
  })
  mkdirSync(outdir, { recursive: true })
  writeFileSync(join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return {
    manifest,
    ms: Math.round(performance.now() - started),
    files: result.outputs.map((o) => relative(root, o.path)),
  }
}
