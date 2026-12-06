import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** A `[processes.<name>]` entry of `tsootr.toml` (RFC 0004). */
export type ProcessEntry = { command: string; port?: number; health?: string; scale?: { min?: number; max?: number } }

/** `tsootr.toml` as the CLI reads it. */
export type Manifest = {
  app: { name: string; kit: string; spec?: string; region?: string }
  build?: { command?: string }
  processes: Record<string, ProcessEntry>
  addons?: Record<string, unknown>
  deploy?: { release?: string }
  env?: Record<string, string>
}

/** One finding about the manifest: errors make it invalid, warnings do not (RFC 0004 rule 7). */
export type ManifestProblem = { level: 'error' | 'warn'; message: string }

const TABLES = ['app', 'build', 'processes', 'addons', 'deploy', 'env']
const KNOWN: Record<string, string[]> = {
  app: ['name', 'kit', 'spec', 'region'],
  build: ['command'],
  deploy: ['release'],
  addons: ['postgres', 'storage'],
}
const PROCESS_KEYS = ['command', 'port', 'health', 'scale']
const KITS = ['ts', 'rust', 'python', 'go', 'cpp']
const REGIONS = ['local', 'af-south', 'af-west', 'af-east', 'ap-southeast', 'ap-south']
const SECRET = /(_KEY|_SECRET|_TOKEN|_PASSWORD)$/

/**
 * Check a parsed manifest against RFC 0004 (the rules of `spec/schemas/tsootr-toml.schema.json`, plus the
 * secret-name warning). Unknown top-level tables are errors; unknown keys inside known tables are warnings.
 */
export function validateManifest(data: unknown): ManifestProblem[] {
  const problems: ManifestProblem[] = []
  const error = (message: string) => problems.push({ level: 'error', message })
  const warn = (message: string) => problems.push({ level: 'warn', message })
  const m = (data ?? {}) as Record<string, unknown>
  for (const key of Object.keys(m)) if (!TABLES.includes(key)) error(`unknown table [${key}]`)
  for (const [table, keys] of Object.entries(KNOWN)) {
    const value = m[table]
    if (value && typeof value === 'object')
      for (const key of Object.keys(value)) if (!keys.includes(key)) warn(`unknown key ${table}.${key}`)
  }

  const app = (m.app ?? {}) as Record<string, unknown>
  if (!m.app) error('[app] is required')
  if (typeof app.name !== 'string' || !/^[a-z][a-z0-9-]{1,38}$/.test(app.name))
    error('app.name is required: 2–39 characters, lowercase letters, digits and dashes, starting with a letter')
  if (!KITS.includes(app.kit as string)) error(`app.kit must be one of ${KITS.join(', ')}`)
  if (app.spec !== undefined && !/^[0-9]+$/.test(String(app.spec)))
    error('app.spec must be a spec major version, e.g. "0"')
  if (app.region !== undefined && !REGIONS.includes(app.region as string))
    error(`app.region must be one of ${REGIONS.join(', ')}`)

  const processes = (m.processes ?? {}) as Record<string, Record<string, unknown>>
  if (!Object.keys(processes).length) error('at least one [processes.<name>] is required')
  for (const [name, p] of Object.entries(processes)) {
    if (typeof p.command !== 'string' || !p.command.trim()) error(`processes.${name}.command is required`)
    if (p.port !== undefined && !(Number.isInteger(p.port) && (p.port as number) >= 1 && (p.port as number) <= 65535))
      error(`processes.${name}.port must be a port number`)
    if (p.health !== undefined && !String(p.health).startsWith('/')) error(`processes.${name}.health must be a path`)
    const scale = (p.scale ?? {}) as { min?: unknown; max?: unknown }
    if (scale.min !== undefined && !(Number.isInteger(scale.min) && (scale.min as number) >= 0))
      error(`processes.${name}.scale.min must be an integer ≥ 0`)
    if (scale.max !== undefined && !(Number.isInteger(scale.max) && (scale.max as number) >= 1))
      error(`processes.${name}.scale.max must be an integer ≥ 1`)
    for (const key of Object.keys(p)) if (!PROCESS_KEYS.includes(key)) warn(`unknown key processes.${name}.${key}`)
  }

  for (const [key, value] of Object.entries((m.env ?? {}) as Record<string, unknown>)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) error(`env.${key}: variable names are UPPER_SNAKE_CASE`)
    if (typeof value !== 'string') error(`env.${key} must be a string`)
    if (SECRET.test(key)) warn(`env.${key} looks like a secret: set it in the platform's environment, not tsootr.toml`)
  }
  return problems
}

/** Read and check `<root>/tsootr.toml`. Undefined when there is none. A TOML syntax error is an error problem. */
export function readManifest(root: string): { manifest: Manifest; problems: ManifestProblem[] } | undefined {
  const path = join(root, 'tsootr.toml')
  if (!existsSync(path)) return undefined
  let data: unknown
  try {
    data = Bun.TOML.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return {
      manifest: { app: { name: '', kit: '' }, processes: {} },
      problems: [{ level: 'error', message: `tsootr.toml: ${error instanceof Error ? error.message : String(error)}` }],
    }
  }
  return { manifest: data as Manifest, problems: validateManifest(data) }
}
