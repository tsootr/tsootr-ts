import { describe, expect, test } from 'bun:test'
import { Database, sql } from '@tsootr/database'
import { SQL } from 'bun'
import { testApp } from '../src'
import { DATABASE_URL, throwawayApp } from './support'

const create = DATABASE_URL ? await throwawayApp() : undefined

describe.skipIf(!DATABASE_URL)("testApp({ database: 'truncate' })", () => {
  const t = testApp({ create, database: 'truncate' })

  test('writes commit, so another connection sees them', async () => {
    await t.post('/notes').json({ title: 'Committed' }).assertCreated()
    const other = new SQL(String(t.app.config('database.url')), { max: 1 })
    expect((await other`select title from notes`).map((r: { title: string }) => r.title)).toEqual(['Committed'])
    await other.close()
  })

  test('…and every table is emptied after each test; migrations stay applied', async () => {
    expect(await t.db.count('notes')).toBe(0)
    const db = t.resolve(Database)
    expect(Number(await db.value(sql`select count(*) from tsootr_migrations`))).toBeGreaterThan(0)
  })
})
