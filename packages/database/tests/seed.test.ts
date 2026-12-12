import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, type Command, ConsoleIO, defineModule, Logger } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { Database, DatabaseProvider, DbSeedCommand, sql } from '../src'
import { describeDb, testDatabase } from './support'

class Captured extends ConsoleIO {
  out = ''
  override write(text: string) {
    this.out += text
  }
}

describeDb('db:seed', () => {
  let t: Awaited<ReturnType<typeof testDatabase>>
  const root = mkdtempSync(join(tmpdir(), 'tsootr-seed-'))
  const src = join(import.meta.dir, '../src')
  // `zones` sorts last by name but is listed first: `teams` points at its rows
  const seeders = {
    zones: `import { Database, seeder, sql } from '${src}'
export default seeder(async (app) => { await app.resolve(Database).exec(sql\`insert into seeded (name) values ('zones')\`) })`,
    teams: `import { Database, seeder, sql } from '${src}'
export default seeder(async (app) => {
  const zones = await app.resolve(Database).many(sql\`select name from seeded where name = 'zones'\`)
  if (!zones.length) throw new Error('zones are not seeded yet')
  await app.resolve(Database).exec(sql\`insert into seeded (name) values ('teams')\`)
})`,
    extras: `import { Database, seeder, sql } from '${src}'
export default seeder(async (app) => { await app.resolve(Database).exec(sql\`insert into seeded (name) values ('extras')\`) })`,
  }
  for (const [module, code] of Object.entries(seeders)) {
    mkdirSync(join(root, 'modules', module), { recursive: true })
    writeFileSync(join(root, 'modules', module, 'seeders.ts'), code)
  }

  beforeAll(async () => {
    t = await testDatabase()
    await t.db.exec(sql`create table seeded (at serial primary key, name text not null)`)
  })
  afterAll(async () => {
    await t?.drop()
    rmSync(root, { recursive: true, force: true })
  })

  test('seeders get the app and run in the order main.ts lists the modules, unlisted ones last', async () => {
    const app = new Application({
      root,
      modules: [defineModule({ name: 'zones' }), defineModule({ name: 'teams' })],
      configs: { database: { url: t.url }, app: { env: 'test' } },
    })
    app.useProviders([DatabaseProvider]).singleton(Logger, () => Logger.null())
    await app.start()
    const io = new Captured()
    app.instance(ConsoleIO, io)
    const code = await runInContext({ app, scope: app.createScope() }, () =>
      (new (DbSeedCommand as unknown as new () => Command)() as unknown as { handle(a: unknown): unknown }).handle({}),
    )
    expect(code).toBe(0)
    const rows = await app.resolve(Database).many<{ name: string }>(sql`select name from seeded order by at`)
    expect(rows.map((r) => r.name)).toEqual(['zones', 'teams', 'extras'])
    expect(io.out).toContain('seeded zones')
    await app.shutdown()
  })
})
