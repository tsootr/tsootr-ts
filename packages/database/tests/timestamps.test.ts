import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Application, Clock } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { Database, id, Repository, sql, table, text, timestamps } from '../src'
import { describeDb, testDatabase } from './support'

const posts = table('posts', { id: id(), title: text(), ...timestamps() })
class PostRepository extends Repository(posts) {}

/** A clock that says what the test tells it. */
class StoppedClock extends Clock {
  at = new Date('2027-03-01T08:00:00Z')
  override now() {
    return new Date(this.at)
  }
}

let t: Awaited<ReturnType<typeof testDatabase>>
let app: Application
const clock = new StoppedClock()
const inApp = <T>(fn: () => Promise<T>) => runInContext({ app, scope: app.createScope() }, fn)
const posts$ = () => app.createScope().resolve(PostRepository)

describeDb('timestamps() (real PostgreSQL)', () => {
  beforeAll(async () => {
    t = await testDatabase()
    app = new Application().instance(Database, t.db).instance(Clock, clock)
    await t.db.exec(sql`create table posts (id uuid primary key, title text not null,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now())`)
  })
  afterAll(async () => {
    await t?.drop()
  })

  test("come from the app's Clock, so a test that moves its clock moves them too", async () => {
    const post = await inApp(() => posts$().create({ title: 'Hello' }))
    expect([post.createdAt, post.updatedAt]).toEqual([clock.now(), clock.now()])

    clock.at = new Date('2027-03-02T09:30:00Z')
    const updated = await inApp(() => posts$().update(post.id, { title: 'Hello again' }))
    expect(updated.createdAt).toEqual(new Date('2027-03-01T08:00:00Z'))
    expect(updated.updatedAt).toEqual(new Date('2027-03-02T09:30:00Z'))
  })
})
