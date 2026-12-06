import { test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { UserFactory } from '../factories'

const t = testApp({ create: createApp })

test('guests are sent to sign in, then back where they were going', async () => {
  await UserFactory.create({ email: 'amina@example.test' })
  await t.get('/customers').assertRedirect('/login')
  await t.post('/login').form({ email: 'amina@example.test', password: 'password' }).assertRedirect('/customers')
  await t.get('/customers').assertOk()
})

test('wrong details: one message, and still a guest', async () => {
  await UserFactory.create({ email: 'amina@example.test' })
  await t
    .post('/login')
    .form({ email: 'amina@example.test', password: 'nope' })
    .assertInvalid({ email: 'do not match' })
  await t.get('/').assertRedirect('/login')
})
