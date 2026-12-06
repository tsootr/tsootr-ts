import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandClass } from './command'
import { TsootrError } from './errors'
import type { ProviderClass } from './provider'

/** One file that plays a role (`tables`, `seeders`, …) in a module (RFC 0002). */
export type ModuleFile = { module: string; path: string }

/** The app's module names: the folders under `modules/`, sorted. */
export function moduleNames(rootDir: string): string[] {
  const dir = join(rootDir, 'modules')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
}

/**
 * The files playing `role` in each module: `modules/<m>/<role>.ts`, or every `.ts` file under `modules/<m>/<role>/`
 * (test files excluded). For tooling (generators, the schema differ, seeding): at runtime the app lists its modules
 * explicitly (RFC 0002 rule 4).
 */
export function moduleFiles(rootDir: string, role: string): ModuleFile[] {
  const files: ModuleFile[] = []
  for (const module of moduleNames(rootDir)) {
    const base = join(rootDir, 'modules', module)
    const single = join(base, `${role}.ts`)
    const folder = join(base, role)
    if (existsSync(single)) files.push({ module, path: single })
    if (existsSync(folder) && statSync(folder).isDirectory()) {
      for (const f of (readdirSync(folder, { recursive: true }) as string[]).filter(isSource).sort())
        files.push({ module, path: join(folder, f) })
    }
  }
  return files
}

const isSource = (f: string) => /(?<!\.test)\.ts$/.test(f)

/**
 * What a module contributes, by role (RFC 0002). Core declares the roles it knows; each package adds its own by
 * declaration merging (`@tsootr/http`: `routes`, `errorHandlers`; `@tsootr/queue`: `jobs`, `schedule`; …), so a
 * module lists only what is installed.
 */
export interface ModuleRoles {
  /** Providers the module needs, added after the app's own (a provider listed twice is kept once). */
  providers?: ProviderClass[]
  /** Console commands (`tsootr <signature>`). */
  commands?: CommandClass[]
}

/** A module: a name (its folder under `modules/`) and what it contributes. */
export type ModuleDefinition = ModuleRoles & { readonly name: string }

/**
 * Declare a module in `modules/<name>/index.ts`; `main.ts` lists the modules (`new Application({ modules })`), so
 * nothing is discovered from the filesystem at runtime (RFC 0002 rule 4).
 *
 * ```ts
 * export const invoices = defineModule({ name: 'invoices', routes, jobs: [sendReminder], schedule })
 * ```
 */
export function defineModule<const M extends ModuleDefinition>(module: M): M {
  if (!/^[a-z][a-z0-9-]*$/.test(module.name))
    throw new TsootrError(
      'module.bad_name',
      `Module name "${module.name}" must be kebab-case (e.g. invoices, stock-counts)`,
    )
  return module
}

/** Everything the modules contribute to one role, in module order: `fromModules(app.modules, 'jobs')`. */
export function fromModules<K extends keyof ModuleRoles>(
  modules: readonly ModuleDefinition[],
  role: K,
): NonNullable<ModuleRoles[K]> extends readonly (infer T)[] ? T[] : NonNullable<ModuleRoles[K]>[] {
  const out: unknown[] = []
  for (const m of modules) {
    const value: unknown = m[role]
    if (Array.isArray(value)) out.push(...value)
    else if (value !== undefined) out.push(value)
  }
  return out as never
}
