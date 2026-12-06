import { expect, test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { TodoFactory } from '../factories'

// one app for this file; each test runs in a transaction that is rolled back (@tsootr/testing)
const t = testApp({ create: createApp })

test('create a todo, then read it', async () => {
  const res = await t.post('/todos').json({ title: 'Call the bank', dueOn: '2027-03-01' }).assertCreated()
  const { id } = await res.json<{ id: string }>()
  await t.get(`/todos/${id}`).assertOk().assertJson({ title: 'Call the bank', dueOn: '2027-03-01', done: false })
  await t.assertDatabaseHas('todos', { id, title: 'Call the bank' })
})

test('invalid input is a 422 listing each field', async () => {
  await t
    .post('/todos')
    .json({ title: '', dueOn: 'next week' })
    .assertStatus(422)
    .assertInvalid({ title: '', dueOn: '' })
})

test('list, update and delete', async () => {
  const todo = await TodoFactory.create({ title: 'Water the plants' })
  await t
    .get('/todos')
    .assertOk()
    .assertJson({ data: [{ title: 'Water the plants' }] })
  await t.patch(`/todos/${todo.id}`).json({ done: true }).assertOk().assertJson({ done: true })
  await t.delete(`/todos/${todo.id}`).assertNoContent()
  await t.get(`/todos/${todo.id}`).assertNotFound()
})

test('each test starts with an empty database', async () => {
  expect(await t.db.count('todos')).toBe(0)
})
