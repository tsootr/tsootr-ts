import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, Logger } from '@tsootr/core'
import { Database, DatabaseProvider, Migrator, moduleMigrations, sql } from '@tsootr/database'
import { SQL } from 'bun'
import { doctor } from '../src'

const DATABASE_URL = process.env.DATABASE_URL

describe.skipIf(!DATABASE_URL)('doctor against PostgreSQL', () => {
  const name = `tsootr_doctor_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  const root = mkdtempSync(join(tmpdir(), 'tsootr-doctor-'))
  let app: Application

  beforeAll(async () => {
    await admin.unsafe(`create database "${name}"`)
    mkdirSync(join(root, 'modules/invoices/migrations'), { recursive: true })
    writeFileSync(
      join(root, 'modules/invoices/migrations/20270101_000000_create_invoices.sql'),
      '-- tsootr:up\ncreate table invoices (id text primary key);\n-- tsootr:down\ndrop table invoices;\n',
    )
    app = new Application({
      root,
      configs: { database: { url: Object.assign(new URL(base), { pathname: `/${name}` }).toString() } },
    }).useProviders([DatabaseProvider])
    app.singleton(Logger, () => Logger.null()).registerProviders()
  })
  afterAll(async () => {
    await app?.shutdown()
    await admin.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.close()
    rmSync(root, { recursive: true, force: true })
  })

  test('connected; pending migrations counted without creating the migrations table; then up to date', async () => {
    const before = (await doctor(app)).checks.filter((c) => c.name === 'database' || c.name === 'migrations')
    expect(before[0]).toEqual({ name: 'database', status: 'ok', message: 'connected' })
    expect(before[1]).toMatchObject({
      name: 'migrations',
      status: 'warn',
      message: expect.stringMatching(/^\d+ pending/),
    })
    const db = app.resolve(Database)
    expect(await db.value(sql`select to_regclass('tsootr_migrations')::text`)).toBeNull()

    await new Migrator(db, { sources: moduleMigrations(root) }).migrate()
    const after = (await doctor(app)).checks.find((c) => c.name === 'migrations')
    expect(after).toEqual({ name: 'migrations', status: 'ok', message: 'up to date' })
  })
})
