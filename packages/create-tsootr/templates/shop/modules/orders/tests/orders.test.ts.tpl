import { expect, test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { ProductRepository } from '../../catalog'
import { ProductFactory } from '../../catalog/factories'
import { cancelUnpaidOrders, sendOrderConfirmation } from '../jobs'
import { orderPlaced } from '../mail'
import { OrderRepository } from '../repositories'

// SHOP_PAYMENTS_SECRET for the payment test: the environment is read when the app is created
process.env.SHOP_PAYMENTS_SECRET = 'test-payments-secret'
const t = testApp({ create: createApp, fakes: ['queue', 'mail'] })

const form = (productId: string, quantity = 2) => ({
  productId,
  quantity,
  name: 'Amina Otieno',
  phone: '0712 345 678',
  email: 'amina@example.test',
})

test('an order takes the stock, keeps the price it was placed at, and queues its confirmation', async () => {
  const product = await ProductFactory.create({ price: 350_000n, currency: 'KES', stock: 5 })
  await t.post('/orders').form(form(product.id)).assertRedirect().assertSessionHas('success')

  const [order] = await t.resolve(OrderRepository).all()
  expect(order).toMatchObject({ quantity: 2, total: 700_000n, phone: '+254712345678', status: 'pending' })
  expect((await t.resolve(ProductRepository).find(product.id))?.stock).toBe(3)
  t.queue.assertDispatched(sendOrderConfirmation, (p) => p.orderId === order?.id)

  await t.runJob(sendOrderConfirmation, { orderId: order?.id as string })
  t.mail.assertSent(orderPlaced, (m) => m.subject === `Order ${order?.ref}`)
})

test('not enough stock: the form shows it, and nothing changes', async () => {
  const product = await ProductFactory.create({ stock: 1 })
  await t.post('/orders').form(form(product.id, 2)).assertRedirect().assertInvalid({ quantity: 'Only 1 left' })
  expect(await t.db.count('orders')).toBe(0)
  expect((await t.resolve(ProductRepository).find(product.id))?.stock).toBe(1)
})

test('the payment provider marks an order paid, with the shared secret only', async () => {
  const product = await ProductFactory.create()
  await t.post('/orders').form(form(product.id, 1))
  const [order] = await t.resolve(OrderRepository).all()
  const paid = `/api/orders/${order?.ref}/paid`

  await t.post(paid).header('x-payments-secret', 'wrong').assertStatus(401)
  await t.post(paid).header('x-payments-secret', 'test-payments-secret').assertNoContent()
  expect((await t.resolve(OrderRepository).find(order?.id))?.status).toBe('paid')
})

test('orders unpaid after a day are cancelled and their stock goes back on sale', async () => {
  t.clock.travelTo('2027-03-01T10:00:00Z')
  const product = await ProductFactory.create({ stock: 3 })
  await t.post('/orders').form(form(product.id, 3))

  t.clock.travelTo('2027-03-02T09:00:00Z') // 23 hours later: still held
  await t.runJob(cancelUnpaidOrders)
  expect((await t.resolve(OrderRepository).all())[0]?.status).toBe('pending')

  t.clock.travelTo('2027-03-02T11:00:00Z')
  await t.runJob(cancelUnpaidOrders)
  expect((await t.resolve(OrderRepository).all())[0]?.status).toBe('cancelled')
  expect((await t.resolve(ProductRepository).find(product.id))?.stock).toBe(3)
})
