import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Application, Command, flag } from '@tsootr/core'
import { buildAssets } from './build'

/** The `vue` config section: `configs: { vue: { entries: { client: 'ui/client.ts' }, tailwind: true } }`. */
export type VueConfig = {
  /** Client entries by name (default `{ client: 'ui/client.ts' }`). */
  entries?: Record<string, string>
  /** Add `bun-plugin-tailwind` to the asset build. */
  tailwind?: boolean
  /** Name prefixes of the routes islands may build URLs for (default: every named route). */
  routes?: string[]
}

/** The asset settings of an app (its `vue` config section). */
export const assetConfig = (app: Application): Pick<VueConfig, 'entries' | 'tailwind'> => {
  const { entries, tailwind } = app.config<VueConfig | undefined>('vue') ?? {}
  return { entries, tailwind }
}

/** `tsootr build`: minified, hashed assets in `public/build/` with `manifest.json` (RFC 0012 §6). */
export class BuildCommand extends Command {
  static signature = 'build'
  static description = 'Build the browser assets (islands, client entries, styles) into public/build'
  static boot = false
  static args = { dev: flag.boolean().describe('Unminified, with source maps') }

  async handle({ dev }: Command.Args<typeof BuildCommand>) {
    const { manifest, ms, files } = await buildAssets({ root: this.app.rootDir, dev, ...assetConfig(this.app) })
    this.success(`built ${files.length} files in ${ms} ms (${Object.keys(manifest.islands).length} islands)`)
    for (const [name, e] of Object.entries(manifest.entries))
      this.line(`  ${name}: ${[e.js, ...(e.css ?? [])].filter(Boolean).join(', ')}`)
  }
}

/**
 * The template checker: `vue-tsc` with the TypeScript it supports. vue-tsc does not run on TypeScript 7 yet (it needs
 * TypeScript's JS API), so it gets its own install with TypeScript 5.9, outside the app; the app keeps TypeScript 7.
 * Drop this once vue-tsc supports TypeScript 7.
 */
export const VUE_TSC = { 'vue-tsc': '3.4.0', typescript: '5.9.3' } as const

/** The folder of the checker install (`~/.cache/tsootr/vue-tsc-<version>`), installed on first use. */
async function vueTsc(log: (line: string) => void): Promise<string> {
  const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'tsootr', `vue-tsc-${VUE_TSC['vue-tsc']}`)
  const bin = join(dir, 'node_modules/.bin/vue-tsc')
  if (existsSync(bin)) return bin
  log(`installing vue-tsc ${VUE_TSC['vue-tsc']} (TypeScript ${VUE_TSC.typescript}) into ${dir}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: VUE_TSC }, null, 2))
  const install = Bun.spawn([process.execPath, 'install', '--no-save'], {
    cwd: dir,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if ((await install.exited) !== 0) throw new Error(`could not install vue-tsc into ${dir}`)
  return bin
}

/** Whether the app has `.vue` files (in `modules/` or `ui/`). */
const hasVue = (dir: string): boolean =>
  existsSync(dir) &&
  readdirSync(dir).some((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? hasVue(p) : f.endsWith('.vue')
  })

/**
 * `tsootr typecheck`: the app's TypeScript (`tsc --noEmit`), then, when the app has `.vue` files, vue-tsc over the
 * whole project: templates, component props and `view(Page, props)` calls.
 */
export class TypecheckCommand extends Command {
  static signature = 'typecheck'
  static description = 'Type-check .ts files, and .vue templates and props with vue-tsc'
  static boot = false

  async handle() {
    const root = this.app.rootDir
    const run = async (argv: string[]) =>
      Bun.spawn(argv, { cwd: root, stdout: 'inherit', stderr: 'inherit' }).exited.then((code) => code)
    const tsc = join(root, 'node_modules/.bin/tsc')
    if (!existsSync(tsc)) {
      this.error('typescript is not installed: bun add -d typescript')
      return 1
    }
    if ((await run([tsc, '--noEmit', '-p', 'tsconfig.json'])) !== 0) return 1
    if (hasVue(join(root, 'modules')) || hasVue(join(root, 'ui'))) {
      const bin = await vueTsc((l) => this.line(l))
      if ((await run([bin, '--noEmit', '-p', 'tsconfig.json'])) !== 0) return 1
    }
    this.success('no type errors')
    return 0
  }
}
