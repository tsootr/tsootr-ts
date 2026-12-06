import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
// packageMigrations: [] everywhere: other test files in this process may have called addMigrations()
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { TsootrError } from '@tsootr/core'
import { checksum, type MigrationSource, Migrator, moduleMigrations, parseMigration, sql } from '../src'
import { describeDb, testDatabase } from './support'

describe('migration files (RFC 0005 §1)', () => {
  test('-- tsootr:up / -- tsootr:down sections and the no-transaction marker', () => {
    const m = parseMigration(
      '/x/20261126_101500_create_bookings.sql',
      '-- tsootr:up\ncreate table a (id int);\n\n-- tsootr:down\ndrop table a;\n',
      'bookings',
    )
    expect(m).toMatchObject({
      name: '20261126_101500_create_bookings',
      module: 'bookings',
      up: 'create table a (id int);',
      down: 'drop table a;',
      transaction: true,
    })
    expect(
      parseMigration(
        '/x/20261126_101500_i.sql',
        '-- tsootr:no-transaction\n-- tsootr:up\ncreate index concurrently i on a (id);',
      ).transaction,
    ).toBe(false)
    expect(() => parseMigration('/x/20261126_101500_bad.sql', 'create table a ();')).toThrow(/missing "-- tsootr:up"/)
    // a plain "-- up" comment is not a marker
    expect(() => parseMigration('/x/20261126_101500_bad.sql', '-- up\ncreate table a ();')).toThrow(/tsootr:up/)
  })

  test('checksums ignore line endings and trailing whitespace (§4)', () => {
    expect(checksum('create table a (id int);  \r\nselect 1;')).toBe(checksum('create table a (id int);\nselect 1;'))
    expect(checksum('create table a (id int);')).not.toBe(checksum('create table a (id bigint);'))
  })

  test('Migrator.create writes a timestamped, empty migration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tsootr-mig-'))
    const path = Migrator.create(dir, 'Add claims index', new Date('2026-11-26T14:30:00Z'))
    expect(basename(path)).toBe('20261126_143000_add_claims_index.sql')
    expect(readFileSync(path, 'utf8')).toBe('-- tsootr:up\n\n\n-- tsootr:down\n\n')
    rmSync(dir, { recursive: true })
  })

  test('moduleMigrations finds modules/<m>/migrations (RFC 0002)', () => {
    const root = mkdtempSync(join(tmpdir(), 'tsootr-app-'))
    for (const d of ['modules/users/migrations', 'modules/todos/migrations', 'modules/empty'])
      Bun.spawnSync(['mkdir', '-p', join(root, d)])
    expect(moduleMigrations(root).map((s) => s.module)).toEqual(['todos', 'users'])
    rmSync(root, { recursive: true })
  })
})

let t: Awaited<ReturnType<typeof testDatabase>>
let users: MigrationSource
let todos: MigrationSource
const write = (source: MigrationSource, name: string, text: string) =>
  writeFileSync(join(source.dir, `${name}.sql`), text)
const migrator = (options: { env?: string } = {}) =>
  new Migrator(t.db, { sources: [users, todos], packageMigrations: [], ...options })
const tables = async () =>
  (
    await t.db.many(
      sql<{
        tableName: string
      }>`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    )
  ).map((r) => r.tableName)

describeDb('Migrator (real PostgreSQL)', () => {
  beforeAll(async () => {
    t = await testDatabase()
    users = { dir: mkdtempSync(join(tmpdir(), 'tsootr-mig-users-')), module: 'users' }
    todos = { dir: mkdtempSync(join(tmpdir(), 'tsootr-mig-todos-')), module: 'todos' }
    write(
      users,
      '20261126_120000_create_users',
      '-- tsootr:up\ncreate table users (id uuid primary key, email text not null unique);\n-- tsootr:down\ndrop table users;',
    )
    write(
      todos,
      '20261126_120100_create_todos',
      `-- tsootr:up
create table todos (id uuid primary key, user_id uuid not null references users (id), title text not null);
create function todos_count() returns bigint language sql as $$ select count(*) from todos; $$;
-- tsootr:down
drop function todos_count();
drop table todos;`,
    )
  })
  afterAll(async () => {
    await t?.drop()
    for (const s of [users, todos]) rmSync(s.dir, { recursive: true, force: true })
  })

  test('conformance migrations.lock: two concurrent runs execute each migration once', async () => {
    const [a, b] = await Promise.all([migrator().migrate(), migrator().migrate()])
    expect([...a, ...b].sort()).toEqual([
      '00000000_000000_tsootr_idempotency',
      '20261126_120000_create_users',
      '20261126_120100_create_todos',
    ])
    expect(a.length === 0 || b.length === 0).toBe(true) // one did everything, the other found nothing pending
    expect(await tables()).toEqual(['todos', 'tsootr_idempotency', 'tsootr_migrations', 'users'])
  })

  test('conformance migrations.apply: one batch, modules and checksums recorded, ordered by id across modules', async () => {
    const rows = await t.db.many(
      sql<{ id: string; module: string; checksum: string; batch: number }>`
        select id, module, checksum, batch from tsootr_migrations order by id`,
    )
    expect(rows.map((r) => [r.id, r.module, r.batch])).toEqual([
      ['00000000_000000_tsootr_idempotency', 'database', 1],
      ['20261126_120000_create_users', 'users', 1],
      ['20261126_120100_create_todos', 'todos', 1],
    ])
    const file = migrator()
      .files()
      .find((f) => f.name === '20261126_120000_create_users')
    expect(rows[1]?.checksum).toBe(file?.checksum as string)
    expect(await migrator().migrate()).toEqual([])
  })

  test('conformance migrations.changed: an edited migration stops the run unless allowed', async () => {
    const path = join(users.dir, '20261126_120000_create_users.sql')
    const original = readFileSync(path, 'utf8')
    writeFileSync(path, original.replace('email text', 'email varchar(320)'))
    expect((await migrator().status()).find((s) => s.name === '20261126_120000_create_users')?.changed).toBe(true)
    const error = (await migrator()
      .migrate()
      .catch((e: unknown) => e)) as TsootrError
    expect(error.code).toBe('migration.changed')
    expect(error.message).toContain('20261126_120000_create_users')
    expect(await migrator().migrate({ allowChanged: true })).toEqual([])
    expect((await migrator().status()).every((s) => !s.changed)).toBe(true)
    writeFileSync(path, original)
    await migrator().migrate({ allowChanged: true })
  })

  test('a new batch, a non-transactional migration, rollback by batch and by step', async () => {
    write(
      todos,
      '20261127_090000_index_todos',
      '-- tsootr:no-transaction\n-- tsootr:up\ncreate index concurrently todos_title_idx on todos (title);\n-- tsootr:down\ndrop index concurrently todos_title_idx;',
    )
    const m = migrator()
    expect(await m.migrate()).toEqual(['20261127_090000_index_todos'])
    expect((await m.status()).at(-1)).toMatchObject({ ran: true, batch: 2 })
    expect(await m.rollback()).toEqual(['20261127_090000_index_todos'])
    expect(await m.rollback({ steps: 1 })).toEqual(['20261126_120100_create_todos'])
    expect(await m.rollback()).toEqual(['20261126_120000_create_users', '00000000_000000_tsootr_idempotency'])
    expect(await tables()).toEqual(['tsootr_migrations'])
    expect(await m.migrate()).toHaveLength(4)
  })

  test('a failing migration rolls back entirely and says which file', async () => {
    write(
      todos,
      '20261128_000000_broken',
      '-- tsootr:up\ncreate table half (id int);\ncreate table half (id int);\n-- tsootr:down\ndrop table half;',
    )
    const error = (await migrator()
      .migrate()
      .catch((e: unknown) => e)) as TsootrError
    expect(error).toBeInstanceOf(TsootrError)
    expect(error.message).toMatch(/^Migration 20261128_000000_broken failed: /)
    expect(await tables()).not.toContain('half') // the first statement was rolled back too
    expect((await migrator().status()).find((s) => s.name === '20261128_000000_broken')?.ran).toBe(false)
    rmSync(join(todos.dir, '20261128_000000_broken.sql'))
  })

  test('fresh is refused in production; works elsewhere', async () => {
    await expect(migrator({ env: 'production' }).fresh()).rejects.toThrow(/refused when TSOOTR_ENV=production/)
    expect(await migrator({ env: 'test' }).fresh()).toHaveLength(4)
  })
})
