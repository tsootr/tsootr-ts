import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type Application, moduleNames } from '@tsootr/core'
import { readManifest } from './manifest'

/** One check of `tsootr doctor` (RFC 0009 §5). */
export type Check = { name: string; status: 'ok' | 'warn' | 'fail'; message: string }

/** What `tsootr doctor --json` prints: the same shape in every kit (RFC 0009 §5). */
export type DoctorReport = {
  ok: boolean
  kit: 'ts'
  spec: string
  env: string
  app: { name: string | null }
  checks: Check[]
  modules: { name: string; listed: boolean; roles: string[] }[]
  processes: { name: string; command: string }[]
}

/** The roles of RFC 0002, plus the ones the TS kit adds. */
const ROLES = [
  'routes',
  'handlers',
  'schemas',
  'tables',
  'jobs',
  'events',
  'commands',
  'schedule',
  'migrations',
  'seeders',
  'factories',
  'tests',
  'repositories',
  'validators',
  'middleware',
  'mails',
  'notifications',
  'policies',
]

/** The roles a module folder has, and roles that are both a file and a folder (RFC 0002 rule 1). */
export function moduleRoles(dir: string): { roles: string[]; both: string[] } {
  const roles: string[] = []
  const both: string[] = []
  for (const role of ROLES) {
    const file = existsSync(join(dir, `${role}.ts`))
    const folder = existsSync(join(dir, role)) && statSync(join(dir, role)).isDirectory()
    if (file || folder) roles.push(role)
    if (file && folder) both.push(role)
  }
  return { roles, both }
}

/** Check the manifest, environment, layout and (when `@tsootr/database` is installed) the database. */
export async function doctor(app: Application): Promise<DoctorReport> {
  const checks: Check[] = []
  const check = (name: string, status: Check['status'], message: string) => checks.push({ name, status, message })
  const env = process.env.TSOOTR_ENV || 'development'

  const read = readManifest(app.rootDir)
  if (!read) check('manifest', 'fail', 'No tsootr.toml in the app root (RFC 0004)')
  else {
    const errors = read.problems.filter((p) => p.level === 'error')
    for (const p of read.problems) check('manifest', p.level === 'error' ? 'fail' : 'warn', p.message)
    if (!errors.length)
      check('manifest', 'ok', `tsootr.toml is valid (${Object.keys(read.manifest.processes).length} processes)`)
    if (read.manifest.app?.kit && read.manifest.app.kit !== 'ts')
      check('manifest', 'fail', `app.kit is "${read.manifest.app.kit}", but this is the TS kit`)
  }

  const key = app.config<string | undefined>('app.key')
  if (key) check('config', 'ok', 'TSOOTR_APP_KEY is set')
  else check('config', env === 'production' ? 'fail' : 'warn', 'TSOOTR_APP_KEY is not set: run `tsootr key:generate`')

  const listed = new Set(app.modules.map((m) => m.name))
  const folders = moduleNames(app.rootDir)
  const modules = [...new Set([...folders, ...listed])].sort().map((name) => {
    const dir = join(app.rootDir, 'modules', name)
    const { roles, both } = existsSync(dir) ? moduleRoles(dir) : { roles: [], both: [] }
    if (!folders.includes(name))
      check('layout', 'fail', `module "${name}" is listed in main.ts but modules/${name}/ is missing`)
    else if (!listed.has(name)) check('layout', 'warn', `modules/${name}/ is not listed in main.ts (modules/index.ts)`)
    for (const role of both) check('layout', 'fail', `modules/${name}: "${role}" is both a file and a folder`)
    return { name, listed: listed.has(name), roles }
  })
  if (!checks.some((c) => c.name === 'layout')) check('layout', 'ok', `${modules.length} module(s)`)

  await checkDatabase(app, check)
  return {
    ok: !checks.some((c) => c.status === 'fail'),
    kit: 'ts',
    spec: read?.manifest.app?.spec ?? '0',
    env,
    app: { name: read?.manifest.app?.name || (app.config<string | undefined>('app.name') ?? null) },
    checks,
    modules,
    processes: Object.entries(read?.manifest.processes ?? {}).map(([name, p]) => ({ name, command: p.command })),
  }
}

/** Connectivity and pending migrations, read-only (the migrations table is not created here). */
async function checkDatabase(app: Application, check: (n: string, s: Check['status'], m: string) => void) {
  // @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
  const db = await import('@tsootr/database').catch(() => undefined)
  if (!db || !app.has(db.Database)) return
  const database = app.resolve(db.Database)
  try {
    await database.value(db.sql`select 1`)
    check('database', 'ok', 'connected')
  } catch (error) {
    check('database', 'fail', `cannot connect: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  // the migration files (the modules' and the packages'), without touching the database
  const names = new db.Migrator(database, { sources: db.moduleMigrations(app.rootDir) }).files().map((f) => f.name)
  const table = await database.value<string | null>(db.sql`select to_regclass('tsootr_migrations')::text`)
  const ran = new Set(
    table ? (await database.many<{ id: string }>(db.sql`select id from tsootr_migrations`)).map((r) => r.id) : [],
  )
  const pending = names.filter((n) => !ran.has(n)).length
  if (pending) check('migrations', 'warn', `${pending} pending: run \`tsootr db:migrate\``)
  else check('migrations', 'ok', 'up to date')
}
