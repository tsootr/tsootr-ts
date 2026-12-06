import { existsSync, readdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { Glob } from 'bun'

const TEMPLATES = join(import.meta.dir, '../templates')

/** The @tsootr/* packages a new app depends on (the template's imports), and those it tests with. */
export const PACKAGES = ['core', 'validation', 'http', 'database', 'queue', 'mail', 'telemetry', 'cli'] as const
export const DEV_PACKAGES = ['testing'] as const

/** This package's version: every @tsootr/* package of a release has the same one. */
export const VERSION: string = (await Bun.file(join(import.meta.dir, '../package.json')).json()).version

export type ScaffoldOptions = {
  /** Where to create the app: missing or empty. Its last segment names the app. */
  dir: string
  /** The @tsootr/* version to depend on. Default: this package's. */
  version?: string
}

/** A 32-byte key, base64, as `tsootr key:generate` makes it (RFC 0003 `TSOOTR_APP_KEY`). */
const randomKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')

/**
 * The names derived from the folder: `My Shop` → `{ name: 'my-shop', title: 'My Shop', db: 'my_shop' }`. The
 * name follows RFC 0004 (`[a-z][a-z0-9-]{1,38}`).
 */
export function names(dir: string) {
  const parts = basename(resolve(dir))
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
  const name = parts.join('-').toLowerCase()
  if (!/^[a-z][a-z0-9-]{1,38}$/.test(name))
    throw new Error(
      `"${basename(dir)}" cannot name an app: use 2 to 39 letters, digits and dashes, starting with a letter`,
    )
  return {
    name,
    title: parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '),
    db: parts.join('_').toLowerCase(),
  }
}

/** The new app's package.json: the @tsootr/* packages at one exact version, and its scripts. */
export function packageJson(name: string, version: string) {
  const tsootr = (list: readonly string[]) => Object.fromEntries(list.map((p) => [`@tsootr/${p}`, version]))
  return {
    name,
    private: true,
    type: 'module',
    scripts: {
      dev: 'tsootr dev',
      test: 'tsootr test',
      typecheck: 'tsc --noEmit',
      lint: 'biome check .',
      check: 'biome check . && tsc --noEmit && tsootr test',
    },
    dependencies: tsootr(PACKAGES),
    devDependencies: {
      ...tsootr(DEV_PACKAGES),
      '@biomejs/biome': '^2.6.9',
      '@types/bun': '^1.3.14',
      typescript: '^7.0.2',
    },
  }
}

/**
 * Write a new app into `dir`, which must be missing or empty. Returns the paths written, relative to `dir`.
 *
 * - `{{name}}`, `{{title}}`, `{{db}}` and `{{testKey}}` are filled in every file.
 * - A leading `_` becomes a dot (npm never publishes `.gitignore` or `.env*` files).
 * - A `.tpl` suffix is dropped: the template's tests must not run in the kit's own test suite.
 * - `.env` is made from `.env.example` with a fresh `TSOOTR_APP_KEY`.
 */
export async function scaffold({ dir, version = VERSION }: ScaffoldOptions): Promise<string[]> {
  const root = resolve(dir)
  if (existsSync(root) && readdirSync(root).length) throw new Error(`${root} exists and is not empty`)
  const { name, title, db } = names(root)
  const vars: Record<string, string> = { name, title, db, testKey: randomKey() }
  const template = join(TEMPLATES, 'default')

  const files = new Map<string, string>()
  for await (const path of new Glob('**/*').scan({ cwd: template, dot: true })) {
    const text = await Bun.file(join(template, path)).text()
    const target = path.replace(/(^|\/)_(?=[^/]*$)/, '$1.').replace(/\.tpl$/, '')
    files.set(
      target,
      text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => vars[key] ?? match),
    )
  }
  files.set('package.json', `${JSON.stringify(packageJson(name, version), null, 2)}\n`)
  files.set('.env', (files.get('.env.example') ?? '').replace(/^TSOOTR_APP_KEY=.*$/m, `TSOOTR_APP_KEY=${randomKey()}`))

  for (const [path, text] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await Bun.write(join(root, path), text)
  }
  return [...files.keys()].sort()
}
