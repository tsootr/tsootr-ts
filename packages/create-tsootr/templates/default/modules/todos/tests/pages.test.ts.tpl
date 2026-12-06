import { test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { TodoFactory } from '../factories'

const t = testApp({ create: createApp })

test('the page lists the todos, rendered on the server, with the form as an island', async () => {
  await TodoFactory.create({ title: 'Water the plants' })
  await t.get('/').assertOk().assertSee('Water the plants').assertSee('data-island="todos/todo-form"')
})

test('the form works without JavaScript: added, or back to the page with the errors', async () => {
  await t.post('/').form({ title: 'Call the bank' }).assertRedirect('/').assertSessionHas('success')
  await t.assertDatabaseHas('todos', { title: 'Call the bank' })
  await t.post('/').form({ title: '' }).assertRedirect('/').assertInvalid({ title: '' })
})
