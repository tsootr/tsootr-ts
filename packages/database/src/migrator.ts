import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Logger, TsootrError } from '@tsootr/core'
import type { Database } from './database'
import { sql } from './sql'

/**
 * SQL-file migrations, as specified by RFC 0005 (spec/rfcs/0005-migrations.md). The `.sql` files are the source of
 * truth, so services written with other Tsootr kits can share the same database and bookkeeping table.
 */

/** A folder of migrations and the module it belongs to (recorded in `tsootr_migrations.module`). */
export type MigrationSource = { dir: string; module: string }

/** The framework's own migrations (idempotency table, …), owned by the `database` module. */
export const FRAMEWORK_MIGRATIONS: MigrationSource = { dir: join(import.meta.dir, '../migrations'), module: 'database' }

const packageMigrations: MigrationSource[] = []

/**
 * Register a package's migrations (e.g. `@tsootr/auth`'s tokens table). They run with the framework's, ordered by id
 * like every other migration. The module defaults to the folder's parent name (`packages/auth/migrations` → `auth`).
 */
export function addMigrations(dir: string, module = basename(dirname(dir))): void {
  if (!packageMigrations.some((s) => s.dir === dir)) packageMigrations.push({ dir, module })
}

/** The app's migration folders: `modules/<module>/migrations` (RFC 0002). */
export function moduleMigrations(rootDir: string): MigrationSource[] {
  const modules = join(rootDir, 'modules')
  if (!existsSync(modules)) return []
  return readdirSync(modules, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(modules, e.name, 'migrations')))
    .map((e) => e.name)
    .sort() // readdir order depends on the filesystem; keep it the same on every machine
    .map((name) => ({ dir: join(modules, name, 'migrations'), module: name }))
}

export type MigrationFile = {
  /** The file name without `.sql`: `YYYYMMDD_HHMMSS_<slug>`. */
  name: string
  module: string
  path: string
  up: string
  down: string | undefined
  /** False when the file is marked `-- tsootr:no-transaction` (needed for `create index concurrently`). */
  transaction: boolean
  checksum: string
}

export type MigrationStatus = {
  name: string
  module: string
  ran: boolean
  batch?: number
  ranAt?: Date
  /** True when the file was edited after it ran (RFC 0005 §4). */
  changed?: boolean
  /** Recorded as applied, but no file here has its id: applied by another service or kit sharing the database. */
  missing?: boolean
}

const NAME = /^\d{8}_\d{6}_[a-z0-9_]+\.sql$/
const UP = /^--\s*tsootr:up\s*$/im
const DOWN = /^--\s*tsootr:down\s*$/im
const NO_TRANSACTION = /^--\s*tsootr:no-transaction\s*$/im
/** RFC 0005 §5: every kit takes this lock, so racing deploys (in any language) migrate once. */
const LOCK_KEY = 'tsootr:migrations'

/** sha256 of the up section with line endings normalized and trailing whitespace removed (RFC 0005 §4). */
export function checksum(up: string): string {
  const normalized = up
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
  return createHash('sha256').update(normalized).digest('hex')
}

/** Split a migration file into its `-- tsootr:up` and `-- tsootr:down` sections. */
export function parseMigration(path: string, text: string, module = 'app'): MigrationFile {
  const name = basename(path, '.sql')
  const up = UP.exec(text)
  const down = DOWN.exec(text)
  if (!up) throw new TsootrError('migration.invalid', `${name}: missing "-- tsootr:up" section`)
  const upEnd = down && down.index > up.index ? down.index : text.length
  const upSql = text.slice(up.index + up[0].length, upEnd).trim()
  return {
    name,
    module,
    path,
    up: upSql,
    down: down
      ? text.slice(down.index + down[0].length, down.index > up.index ? text.length : up.index).trim()
      : undefined,
    transaction: !NO_TRANSACTION.test(text),
    checksum: checksum(upSql),
  }
}

type Applied = { module: string; checksum: string; batch: number; ranAt: Date }

/**
 * Runs migrations from the framework, registered packages and the app's modules, in one global id order. Each file
 * runs in its own transaction (unless marked otherwise) and is recorded with its batch and checksum. The whole run
 * holds an advisory lock, so concurrent runs execute each migration once.
 */
export class Migrator {
  readonly sources: MigrationSource[]
  private readonly env: string
  private readonly log: Logger

  constructor(
    private readonly db: Database,
    options: {
      /** App migration folders, usually `moduleMigrations(rootDir)`. */
      sources?: MigrationSource[]
      env?: string
      log?: Logger
      /** Package migration folders (default: those registered with `addMigrations()` in this process). */
      packageMigrations?: readonly MigrationSource[]
    } = {},
  ) {
    this.sources = [
      FRAMEWORK_MIGRATIONS,
      ...(options.packageMigrations ?? packageMigrations),
      ...(options.sources ?? []),
    ]
    this.env = options.env ?? 'development'
    this.log = options.log ?? Logger.null()
  }

  /** Every migration file, ordered by id (RFC 0005 §2). */
  files(): MigrationFile[] {
    const files: MigrationFile[] = []
    for (const { dir, module } of this.sources) {
      if (!existsSync(dir)) continue
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
        if (!NAME.test(file)) throw new TsootrError('migration.invalid_name', `${file}: use YYYYMMDD_HHMMSS_name.sql`)
        const path = join(dir, file)
        files.push(parseMigration(path, readFileSync(path, 'utf8'), module))
      }
    }
    const names = new Set<string>()
    for (const f of files) {
      if (names.has(f.name)) throw new TsootrError('migration.duplicate', `Two migrations are named ${f.name}`)
      names.add(f.name)
    }
    return files.sort((a, b) => a.name.localeCompare(b.name))
  }

  private async ensureTable(): Promise<void> {
    await this.db.exec(sql`create table if not exists tsootr_migrations (
      id text primary key,
      module text not null,
      checksum text not null,
      batch integer not null,
      applied_at timestamptz not null default now(),
      duration_ms integer not null)`)
  }

  private async applied(): Promise<Map<string, Applied>> {
    const rows = await this.db.many(
      sql<{ id: string } & Applied>`select id, module, checksum, batch, applied_at as ran_at from tsootr_migrations`,
    )
    return new Map(rows.map(({ id, ...rest }) => [id, rest]))
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.advisoryLock(LOCK_KEY, async () => {
      await this.ensureTable()
      return fn()
    })
  }

  async status(): Promise<MigrationStatus[]> {
    await this.ensureTable()
    const applied = await this.applied()
    const files = this.files()
    const known = new Set(files.map((f) => f.name))
    const elsewhere: MigrationStatus[] = [...applied]
      .filter(([id]) => !known.has(id))
      .map(([id, a]) => ({ name: id, module: a.module, ran: true, batch: a.batch, ranAt: a.ranAt, missing: true }))
    const local: MigrationStatus[] = files.map((f) => {
      const a = applied.get(f.name)
      if (!a) return { name: f.name, module: f.module, ran: false }
      return {
        name: f.name,
        module: f.module,
        ran: true,
        batch: a.batch,
        ranAt: a.ranAt,
        changed: a.checksum !== f.checksum,
      }
    })
    return [...local, ...elsewhere].sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * Run pending migrations and return their names. Refuses to run when an applied file was edited (RFC 0005 §4),
   * unless `allowChanged`, which only records the new checksums.
   */
  migrate(options: { allowChanged?: boolean } = {}): Promise<string[]> {
    return this.locked(async () => {
      const applied = await this.applied()
      const files = this.files()
      const changed = files.filter((f) => {
        const a = applied.get(f.name)
        return a !== undefined && a.checksum !== f.checksum
      })
      if (changed.length && !options.allowChanged) {
        throw new TsootrError(
          'migration.changed',
          `Applied migrations were edited: ${changed.map((f) => f.name).join(', ')}. ` +
            'Write a new migration instead, or pass --allow-changed to accept the edit.',
        )
      }
      for (const f of changed) {
        await this.db.exec(sql`update tsootr_migrations set checksum = ${f.checksum} where id = ${f.name}`)
        this.log.warn('migration checksum updated', { migration: f.name })
      }

      const pending = files.filter((f) => !applied.has(f.name))
      if (!pending.length) return []
      const batch = Math.max(0, ...[...applied.values()].map((a) => a.batch)) + 1
      for (const m of pending) {
        const started = performance.now()
        await this.apply(m, m.up, (run) =>
          run(sql`insert into tsootr_migrations (id, module, checksum, batch, duration_ms)
            values (${m.name}, ${m.module}, ${m.checksum}, ${batch}, ${Math.round(performance.now() - started)})`),
        )
        this.log.info('migrated', { migration: m.name, module: m.module, batch })
      }
      return pending.map((m) => m.name)
    })
  }

  /**
   * Undo the last batch, newest first, or the last `steps` migrations when given (RFC 0005 §6).
   * Returns the names rolled back.
   */
  rollback(options: { steps?: number } = {}): Promise<string[]> {
    return this.locked(async () => {
      const applied = await this.applied()
      const newestFirst = [...applied.keys()].sort().reverse()
      const lastBatch = Math.max(0, ...[...applied.values()].map((a) => a.batch))
      const targets =
        options.steps !== undefined
          ? newestFirst.slice(0, options.steps)
          : newestFirst.filter((id) => applied.get(id)?.batch === lastBatch)
      const files = new Map(this.files().map((f) => [f.name, f]))
      for (const name of targets) {
        const m = files.get(name)
        if (!m) throw new TsootrError('migration.missing_file', `${name} was run but its file is gone`)
        if (!m.down) throw new TsootrError('migration.no_down', `${name} has no "-- tsootr:down" section`)
        await this.apply(m, m.down, (run) => run(sql`delete from tsootr_migrations where id = ${name}`))
        this.log.info('rolled back', { migration: name })
      }
      return targets
    })
  }

  /** Drop everything in the public schema and migrate from scratch. Development and test only. */
  async fresh(): Promise<string[]> {
    if (this.env === 'production')
      throw new TsootrError('migration.fresh_in_production', 'db:fresh is refused when TSOOTR_ENV=production')
    await this.db.pool.unsafe('drop schema public cascade; create schema public;')
    return this.migrate()
  }

  private async apply(
    m: MigrationFile,
    script: string,
    record: (run: (q: ReturnType<typeof sql>) => Promise<unknown>) => Promise<unknown>,
  ) {
    try {
      if (m.transaction) {
        await this.db.transaction(async (tx) => {
          await tx.handle.unsafe(script)
          await record((q) => tx.exec(q))
        })
      } else {
        await this.db.pool.unsafe(script)
        await record((q) => this.db.exec(q))
      }
    } catch (error) {
      throw new TsootrError('migration.failed', `Migration ${m.name} failed: ${(error as Error).message}`, {
        cause: error,
      })
    }
  }

  /** Write a new, empty migration file into `dir` (for `make:migration`). Returns its path. */
  static create(dir: string, name: string, now = new Date()): string {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
    const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${stamp}_${slug}.sql`)
    writeFileSync(path, '-- tsootr:up\n\n\n-- tsootr:down\n\n')
    return path
  }
}
