import { test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { UserFactory } from '../../accounts/factories'

const t = testApp({ create: createApp })

test('a signed-in user adds a customer; a bad email is shown on the form', async () => {
  t.actingAs(await UserFactory.create())
  await t
    .post('/customers')
    .form({ name: 'Savannah Logistics', email: 'accounts@savannah.test', phone: '0712 345 678' })
    .assertRedirect('/customers')
  await t.assertDatabaseHas('customers', { name: 'Savannah Logistics', phone: '+254712345678' })
  await t.get('/customers').assertOk().assertSee('Savannah Logistics')
  await t.post('/customers').form({ name: 'Nope', email: 'not an email' }).assertInvalid({ email: '' })
})
