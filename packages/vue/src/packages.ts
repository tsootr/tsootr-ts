/**
 * Packages that ship Vue components (`@tsootr/vue-components`, `@tsootr/admin`, your own). A package says what it
 * has in its package.json, under `tsootr`:
 *
 * ```json
 * "tsootr": {
 *   "components": { "LineChart": "./src/charts/line-chart.vue" },
 *   "runtime": "./src/runtime.ts",
 *   "views": "./src/views"
 * }
 * ```
 *
 * - `components`: the `.vue` file behind each named export, so `<LineChart hydrate>` imported by name from the
 *   package becomes an island;
 * - `runtime`: a browser script `<Assets>` adds to pages whose components called `useRuntime('<package>')`;
 * - `views`: a folder of the package's own views, searched for islands like the app's `modules/` and `ui/`.
 *
 * The asset build reads this without booting the app: from the app's dependencies, in `node_modules`.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

export type VuePackage = {
  name: string
  /** The package folder (real path). */
  dir: string
  /** Named export → absolute `.vue` path. */
  components: Record<string, string>
  runtime?: string
  views?: string
}

type Manifest = {
  name?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  tsootr?: { components?: Record<string, string>; runtime?: string; views?: string }
}

const read = (file: string): Manifest | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Manifest
  } catch {
    return undefined
  }
}

const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** The app's dependencies that declare Vue content under `tsootr` in their package.json. */
export function vuePackages(root: string): VuePackage[] {
  const app = read(join(root, 'package.json'))
  const names = Object.keys({ ...app?.dependencies, ...app?.devDependencies })
  const found: VuePackage[] = []
  for (const name of names.sort()) {
    const folder = join(root, 'node_modules', name)
    if (!existsSync(join(folder, 'package.json'))) continue
    const dir = real(folder)
    const meta = read(join(dir, 'package.json'))?.tsootr
    if (!meta) continue
    found.push({
      name,
      dir,
      components: Object.fromEntries(Object.entries(meta.components ?? {}).map(([k, v]) => [k, resolve(dir, v)])),
      runtime: meta.runtime ? resolve(dir, meta.runtime) : undefined,
      views: meta.views ? resolve(dir, meta.views) : undefined,
    })
  }
  return found
}

const owners = new Map<string, { name: string; dir: string } | null>()

/** The package a file belongs to: the nearest package.json with a name, by its real path. */
export function packageOf(file: string): { name: string; dir: string } | null {
  let dir = dirname(real(file))
  const seen: string[] = []
  for (;;) {
    const cached = owners.get(dir)
    if (cached !== undefined) {
      for (const d of seen) owners.set(d, cached)
      return cached
    }
    seen.push(dir)
    const name = existsSync(join(dir, 'package.json')) ? read(join(dir, 'package.json'))?.name : undefined
    if (name) {
      const owner = { name, dir }
      for (const d of seen) owners.set(d, owner)
      return owner
    }
    const parent = dirname(dir)
    if (parent === dir) {
      for (const d of seen) owners.set(d, null)
      return null
    }
    dir = parent
  }
}

/**
 * The island id of a component in a package other than the app: `pkg:<package>/<path without .vue>`. Undefined for
 * the app's own files.
 */
export function packageComponentId(filename: string, root: string): string | undefined {
  const owner = packageOf(filename)
  if (!owner || owner.dir === real(root)) return undefined
  return `pkg:${owner.name}/${relative(owner.dir, real(filename))
    .replace(/\\/g, '/')
    .replace(/\.vue$/, '')}`
}
