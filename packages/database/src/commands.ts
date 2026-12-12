import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { arg, Command, flag, moduleFiles, names, TsootrError } from '@tsootr/core'
import { Database } from './database'
import {
  type Change,
  diffSchemas,
  introspect,
  loadModuleTables,
  loadTables,
  migrationSql,
  type RenameCandidate,
  renameCandidates,
  tableSpec,
} from './differ'
import { decrypt, encrypt, needsReencrypt } from './encryption'
import { isSeeder } from './factory'
import { Migrator, moduleMigrations } from './migrator'
import { sql } from './sql'
import { snake } from './table'

const STUBS = join(import.meta.dir, '../stubs')

/** RFC 0009 §4: pending or conflicting migrations. */
const EXIT_MIGRATIONS = 4

abstract class DatabaseCommand extends Command {
  protected migrator(): Migrator {
    return new Migrator(this.app.resolve(Database), {
      sources: moduleMigrations(this.app.rootDir),
      env: this.env,
      log: this.log,
    })
  }
  protected get env(): string {
    return String(this.app.config('app.env') ?? 'development')
  }
  protected get production(): boolean {
    return this.env === 'production'
  }
  /** Changes to production data need `--force` (RFC 0005 §7). */
  protected guard(force: boolean, what: string): boolean {
    if (this.production && !force) {
      this.error(`${what} in production: add --force if you really mean it`)
      return false
    }
    return true
  }
  /**
   * Diff every module's tables against the database, asking about possible renames; prints each change and the
   * module that owns its table (undefined for a table no module defines any more, i.e. a drop).
   */
  protected async schemaChanges(): Promise<{ change: Change; module: string | undefined }[]> {
    const owned = await loadModuleTables(this.app.rootDir)
    const desired = owned.map((o) => tableSpec(o.table))
    const actual = await introspect(this.app.resolve(Database))
    const renames: RenameCandidate[] = []
    for (const c of renameCandidates(desired, actual)) {
      const answer = await this.choose(`${c.table}.${c.from} → ${c.to}: rename or drop+add?`, ['rename', 'drop+add'])
      if (answer === 'rename') renames.push(c)
    }
    const moduleOf = new Map(owned.map((o) => [o.table.name, o.module]))
    return diffSchemas(desired, actual, renames).map((change) => {
      this.line(`  ${change.label}`)
      if (change.warning) this.warn(change.warning)
      return { change, module: moduleOf.get(change.table) }
    })
  }
  /**
   * Run every module's seeders (`modules/<m>/seeders.ts` or `seeders/`), or one module's, each in a transaction.
   * Modules seed in the order `main.ts` lists them (one module's data often points at another's), then any module
   * folder not listed, by name.
   */
  protected async seed(only?: string): Promise<number> {
    const listed = this.app.modules.map((m) => m.name)
    const rank = (module: string) => (listed.includes(module) ? listed.indexOf(module) : listed.length)
    const files = moduleFiles(this.app.rootDir, 'seeders')
      .filter((f) => !only || f.module === only)
      .map((f, i) => ({ ...f, i }))
      .sort((a, b) => rank(a.module) - rank(b.module) || a.i - b.i)
    if (!files.length) {
      this.warn(only ? `Module ${only} has no seeders` : 'No module has seeders')
      return only ? 1 : 0
    }
    for (const { module, path } of files) {
      const mod = await import(path)
      if (!isSeeder(mod.default)) throw new Error(`${path} must \`export default seeder(async (app) => { … })\``)
      await this.app.resolve(Database).transaction(() => mod.default.run(this.app))
      this.success(`seeded ${module}: ${basename(path, '.ts')}`)
    }
    return 0
  }
}

/** `tsootr db:migrate`: run pending migrations (RFC 0005). Advisory-locked: concurrent runs execute each once. */
export class MigrateCommand extends DatabaseCommand {
  static signature = 'db:migrate'
  static description = 'Run pending migrations'
  static args = {
    force: flag.boolean().describe('Required in production'),
    allowChanged: flag.boolean().describe('Accept edits to migrations that already ran (records the new checksums)'),
    seed: flag.boolean().describe('Run the seeders afterwards'),
  }

  async handle({ force, allowChanged, seed }: Command.Args<typeof MigrateCommand>) {
    if (!this.guard(force, 'Migrating')) return 1
    let ran: string[]
    try {
      ran = await this.migrator().migrate({ allowChanged })
    } catch (error) {
      if (error instanceof TsootrError && error.code === 'migration.changed') {
        this.error(error.message)
        return EXIT_MIGRATIONS
      }
      throw error
    }
    if (!ran.length) this.info('Nothing to migrate')
    for (const name of ran) this.success(name)
    if (seed) return this.seed()
  }
}

/** `tsootr db:status`: every migration, whether it ran, in which batch, and whether it was edited since. */
export class MigrateStatusCommand extends DatabaseCommand {
  static signature = 'db:status'
  static description = 'Which migrations ran, in which batch'
  static args = { json: flag.boolean() }

  async handle({ json }: Command.Args<typeof MigrateStatusCommand>) {
    const status = await this.migrator().status()
    // RFC 0009 §6: the same shape in every kit
    if (json)
      return this.line(
        JSON.stringify({
          migrations: status.map((s) => ({
            id: s.name,
            module: s.module,
            applied: s.ran,
            batch: s.batch ?? null,
            applied_at: s.ranAt?.toISOString() ?? null,
            changed: s.changed ?? false,
            file: !s.missing,
          })),
        }),
      )
    this.table(
      status.map((s) => ({
        migration: s.name,
        module: s.module,
        ran: s.ran ? (s.missing ? 'yes (no file here)' : s.changed ? 'yes (edited!)' : 'yes') : 'pending',
        batch: s.batch ?? '',
        at: s.ranAt,
      })),
    )
  }
}

/** `tsootr db:rollback`: undo the last batch, or the last `--step` migrations. */
export class MigrateRollbackCommand extends DatabaseCommand {
  static signature = 'db:rollback'
  static description = 'Roll back the last batch (or the last --step n migrations)'
  static args = { step: flag.number().optional().describe('Number of migrations'), force: flag.boolean() }

  async handle({ step, force }: Command.Args<typeof MigrateRollbackCommand>) {
    if (!this.guard(force, 'Rolling back')) return 1
    const rolled = await this.migrator().rollback({ steps: step })
    if (!rolled.length) this.info('Nothing to roll back')
    for (const name of rolled) this.success(`rolled back ${name}`)
  }
}

/** `tsootr db:fresh`: drop everything and migrate from scratch. Development and test only. */
export class MigrateFreshCommand extends DatabaseCommand {
  static signature = 'db:fresh'
  static description = 'Drop every table and migrate from scratch (refused in production)'
  static args = { seed: flag.boolean().describe('Run the seeders afterwards') }

  async handle({ seed }: Command.Args<typeof MigrateFreshCommand>) {
    if (this.production) {
      this.error('db:fresh drops every table; it is refused in production')
      return 1
    }
    for (const name of await this.migrator().fresh()) this.success(name)
    if (seed) return this.seed()
  }
}

/** `tsootr db:seed [module]`: run the seeders of every module, or of one. */
export class DbSeedCommand extends DatabaseCommand {
  static signature = 'db:seed'
  static description = "Run every module's seeders (or one module's)"
  static args = {
    module: arg.string().optional().describe('e.g. invoices (modules/invoices/seeders.ts)'),
    force: flag.boolean(),
  }

  handle({ module, force }: Command.Args<typeof DbSeedCommand>) {
    return this.guard(force, 'Seeding') ? this.seed(module) : 1
  }
}

const stamp = (now: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
}

/**
 * `tsootr make:migration invoices add_due_index` → an empty `modules/invoices/migrations/<stamp>_add_due_index.sql`.
 * `tsootr make:migration invoices --from-tables` → the SQL that brings the database to the module's tables. Drift in
 * other modules is listed but not written: each module owns its migrations.
 */
export class MakeMigrationCommand extends DatabaseCommand {
  static signature = 'make:migration'
  static description = "Create a SQL migration in a module: empty, or --from-tables (diff the module's tables)"
  static boot = false
  static args = {
    module: arg.string().describe('e.g. invoices'),
    name: arg.string().optional().describe('snake_case, e.g. create_invoices'),
    fromTables: flag.boolean().describe("Write the SQL for what the module's tables changed"),
  }

  async handle({ module, name, fromTables }: Command.Args<typeof MakeMigrationCommand>) {
    if (!this.requireModule(module)) return 1
    const dir = `modules/${module}/migrations`
    if (!fromTables) {
      if (!name) {
        this.error('A name, or --from-tables')
        return 2
      }
      const snakeName = names(name).snake
      const table = /^create_(\w+)$/.exec(snakeName)?.[1]
      const stub = table ? 'migration.create.stub' : 'migration.stub'
      return this.generate(STUBS, stub, `${dir}/${stamp(this.clock.now())}_${snakeName}.sql`, { table: table ?? '' })
        ? 0
        : 1
    }
    await this.app.start()
    const all = await this.schemaChanges()
    // a dropped table belongs to no module any more: it goes with the module the migration is made for
    const changes = all.filter((c) => c.module === module || c.module === undefined).map((c) => c.change)
    const elsewhere = [...new Set(all.filter((c) => c.module && c.module !== module).map((c) => c.module))]
    if (elsewhere.length) this.warn(`Not written here, other modules have drift too: ${elsewhere.join(', ')}`)
    if (!changes.length) {
      this.info(`Nothing to migrate: the database matches modules/${module}/tables`)
      return 0
    }
    const tables = [...new Set(changes.map((c) => c.table))]
    const created = changes.every((c) => c.label.startsWith('+ table'))
    const fallback = tables.length === 1 ? `${created ? 'create' : 'update'}_${tables[0]}` : `update_${module}`
    const file = `${dir}/${stamp(this.clock.now())}_${names(name ?? fallback).snake}.sql`
    const review = changes.filter((c) => c.warning).map((c) => `-- review: ${c.warning}\n`)
    mkdirSync(join(this.app.rootDir, dir), { recursive: true })
    writeFileSync(join(this.app.rootDir, file), `${review.join('')}${migrationSql(changes)}`)
    this.success(file)
    return 0
  }
}

/**
 * `tsootr db:shell`: `psql` on the app's database (`config database.url`). The password goes through `PGPASSWORD`,
 * never the command line (where `ps` shows it). `--command` runs one statement and exits.
 */
export class DbShellCommand extends Command {
  static signature = 'db:shell'
  static description = 'Open psql on the app database'
  static boot = false
  static args = { command: flag.string().optional().alias('c').describe('Run one SQL statement and exit') }

  async handle({ command }: Command.Args<typeof DbShellCommand>) {
    const configured = this.app.config<string | undefined>('database.url')
    if (!configured) {
      this.error('No database configured (config/database.ts → url)')
      return 1
    }
    const psql = Bun.which('psql')
    if (!psql) {
      this.error('psql is not installed (Debian/Ubuntu: apt install postgresql-client; macOS: brew install libpq)')
      return 1
    }
    const url = new URL(configured)
    const password = decodeURIComponent(url.password)
    url.password = ''
    const proc = Bun.spawn([psql, url.toString(), ...(command ? ['-c', command] : [])], {
      stdio: ['inherit', 'inherit', 'inherit'],
      env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) },
    })
    return await proc.exited
  }
}

/** `tsootr db:diff`: the drift between every module's tables and the database, without writing anything. */
export class DbDiffCommand extends DatabaseCommand {
  static signature = 'db:diff'
  static description = "Show the drift between the modules' tables and the database (writes nothing)"
  static args = { sql: flag.boolean().describe('Print the SQL too') }

  async handle({ sql }: Command.Args<typeof DbDiffCommand>) {
    const changes = (await this.schemaChanges()).map((c) => c.change)
    if (!changes.length) this.info("No drift: the database matches the modules' tables")
    else if (sql) this.line(`\n${migrationSql(changes)}`)
  }
}

/**
 * `tsootr db:reencrypt`: after a key rotation, re-encrypt every `encrypted()` column value that was made with a key in
 * TSOOTR_APP_PREVIOUS_KEYS, with TSOOTR_APP_KEY. Safe to run twice; values already on TSOOTR_APP_KEY are left alone.
 */
export class DbReencryptCommand extends DatabaseCommand {
  static signature = 'db:reencrypt'
  static description = 'Re-encrypt encrypted columns made with a previous key (after a key rotation)'
  static args = { batch: flag.number().default(500).describe('Rows read at a time') }

  async handle({ batch }: Command.Args<typeof DbReencryptCommand>) {
    const db = this.app.resolve(Database)
    let total = 0
    for (const table of await loadTables(this.app.rootDir)) {
      const columns = Object.entries(table.columns)
        .filter(([, c]) => c.def.encrypted)
        .map(([key]) => snake(key))
      if (!columns.length) continue
      const pk = snake(table.primaryKey)
      let updated = 0
      let after: unknown
      for (;;) {
        const rows = await db.many<Record<string, unknown>>(
          sql`select ${sql.ident(pk)} as pk, ${sql.join(columns.map((c) => sql.ident(c)))} from ${sql.ident(table.name)}
            ${after === undefined ? sql.empty : sql`where ${sql.ident(pk)} > ${after}`}
            order by ${sql.ident(pk)} limit ${batch}`,
        )
        for (const row of rows) {
          const changes = columns.filter((c) => {
            const v = row[c.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())]
            return typeof v === 'string' && needsReencrypt(v)
          })
          if (!changes.length) continue
          const set = changes.map((c) => {
            const v = row[c.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] as string
            return sql`${sql.ident(c)} = ${encrypt(decrypt(v))}`
          })
          await db.exec(sql`update ${sql.ident(table.name)} set ${sql.join(set)} where ${sql.ident(pk)} = ${row.pk}`)
          updated++
        }
        if (rows.length < batch) break
        after = rows.at(-1)?.pk
      }
      if (updated) this.success(`${table.name}: ${updated} row${updated === 1 ? '' : 's'} re-encrypted`)
      total += updated
    }
    if (!total) this.info('Nothing to re-encrypt: every encrypted value uses TSOOTR_APP_KEY')
  }
}

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. Invoice'),
  force: flag.boolean(),
}
/** `make:<kind> <module> <name>`: one file in `modules/<module>/<role>/` (RFC 0002). */
const make = (kind: 'table' | 'repository' | 'factory' | 'seeder', role: string) =>
  class extends DatabaseCommand {
    static signature = `make:${kind}`
    static description = `Create a ${kind} in a module`
    static boot = false
    static args = makeArgs
    handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
      if (!this.requireModule(module)) return 1
      const n = names(name, kind)
      const plural = n.snake.endsWith('s') ? n.snake : `${n.snake}s`
      const tableName = names(name, 'table')
      return this.generate(
        STUBS,
        `${kind}.stub`,
        `modules/${module}/${role}/${n.file}.ts`,
        { ...n, plural, tableVar: `${tableName.camel}s`.replace(/ss$/, 's'), tableFile: tableName.file },
        force,
      )
        ? 0
        : 1
    }
  }

export const databaseCommands = [
  DbReencryptCommand,
  MigrateCommand,
  MigrateStatusCommand,
  MigrateRollbackCommand,
  MigrateFreshCommand,
  DbSeedCommand,
  MakeMigrationCommand,
  DbDiffCommand,
  DbShellCommand,
  make('table', 'tables'),
  make('repository', 'repositories'),
  make('factory', 'factories'),
  make('seeder', 'seeders'),
]
