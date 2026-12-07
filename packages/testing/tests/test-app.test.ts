import { describe, expect, test } from 'bun:test'
import { sessionKey as authSessionKey } from '@tsootr/auth'
import { lte } from '@tsootr/database'
import { testApp } from '../src'
import { sessionKey } from '../src/request'
import { digest, indexNote, NoteCreated, NoteFactory, noteCreatedMail, UserRepository } from './fixture/modules/notes'
import { DATABASE_URL, throwawayApp } from './support'

const create = DATABASE_URL ? await throwawayApp() : undefined

test('actingAs() writes the session key @tsootr/auth reads, for every kind of user', () => {
  for (const kind of ['user', 'operator', 'staff']) expect(sessionKey(kind)).toBe(authSessionKey(kind))
  expect(sessionKey()).toBe(authSessionKey('user'))
})

describe.skipIf(!DATABASE_URL)('testApp()', () => {
  const t = testApp({ create, fakes: ['events', 'queue', 'mail'] })
  const ada = () => t.resolve(UserRepository).create({ id: Bun.randomUUIDv7(), name: 'Ada', email: 'ada@notes.test' })

  test('a form post: CSRF token added, validation errors flashed with the old input, redirect back', async () => {
    await t
      .post('/notes')
      .form({ title: 'ab' })
      .assertRedirect()
      .assertInvalid({ title: '3' })
      .assertOldInput({ title: 'ab' })
    t.events.assertNothingEmitted()
  })

  test('a valid post: row written, event, job and mail faked; flash; follow the redirect', async () => {
    t.clock.travelTo('2027-03-01T08:00:00Z')
    await t.post('/notes').form({ title: 'Groceries' }).assertRedirect('/notes').assertSessionHas('success')
    await t.assertDatabaseHas('notes', { title: 'Groceries', createdAt: new Date('2027-03-01T08:00:00Z') })
    await t.assertDatabaseHas('notes', { createdAt: lte(new Date('2027-03-02')) })
    t.events.assertEmitted(NoteCreated, (p) => p.title === 'Groceries')
    t.queue.assertDispatched(indexNote, (p) => p.title === 'Groceries')
    t.mail.assertSent(noteCreatedMail, (m) => m.subject === 'New note: Groceries')
    await t
      .get('/notes')
      .assertOk()
      .assertJson({ notes: [{ title: 'Groceries' }] })
    await t.post('/notes').form({ title: 'Plants' }).follow().assertOk().assertSee('Plants')
  })

  test('each test runs in a rolled-back transaction, with fresh fakes', async () => {
    expect(await t.db.count('notes')).toBe(0)
    await t.assertDatabaseMissing('notes', { title: 'Groceries' })
    expect(t.queue.dispatched).toEqual([])
  })

  test('JSON writes: CSRF header added; 422 errors; 201', async () => {
    await t.post('/notes').json({ title: '' }).assertStatus(422).assertInvalid({ title: '3' })
    await t.post('/notes').json({ title: 'Books' }).assertCreated().assertJson({ title: 'Books' })
    await t.post('/notes').json({ title: 'Books' }).header('x-csrf-token', 'wrong').assertStatus(419)
  })

  test('live validation only validates', async () => {
    await t.post('/notes').json({ title: 'Books' }).liveValidate(['title']).assertLiveValid()
    expect(await t.db.count('notes')).toBe(0)
  })

  test('cookies are kept between the requests of a test, and cleared between tests', async () => {
    await t.post('/counter').json({}).assertJson({ n: 1 })
    await t.post('/counter').json({}).assertJson({ n: 2 })
  })

  test('…cleared', async () => {
    await t.post('/counter').json({}).assertJson({ n: 1 })
  })

  test('actingAs signs in through the session; t.auth reads who is signed in', async () => {
    await t.get('/me').assertRedirect('/login')
    const user = await ada()
    t.actingAs(user)
    await t.get('/me').assertOk().assertJson({ name: 'Ada' })
    expect(t.auth.user()?.name).toBe('Ada')
    expect(t.auth.check()).toBe(true)
  })

  test('the clock is fake and per test; the schedule runs at its time', async () => {
    expect((await (await t.get('/time')).json()).now).toBe(t.clock.now().toISOString())
    t.clock.travelTo('2027-03-01T07:59:00Z')
    expect(await t.runSchedule()).toEqual([])
    t.clock.advance('1m')
    expect((await t.runSchedule()).map((r) => r.name)).toEqual([digest.name])
    t.queue.assertDispatched(digest)
  })

  test('factories and repositories work directly in a test (the test is a unit of work)', async () => {
    const note = await NoteFactory.create({ title: 'From a factory' })
    await t.assertDatabaseHas('notes', { id: note.id, title: 'From a factory' })
  })

  test('runJob() runs a job as a worker would; its payload is checked', async () => {
    await t.runJob(indexNote, { title: 'Indexed' })
    await expect(t.runJob(indexNote, { title: 1 } as never)).rejects.toThrow()
  })

  test('swap() lasts for one test', async () => {
    t.swap(UserRepository, { create: async () => ({ id: 'x' }) } as never)
    expect(await ada()).toEqual({ id: 'x' } as never)
  })

  test('…swaps restored', async () => {
    expect((await ada()).name).toBe('Ada')
  })
})
