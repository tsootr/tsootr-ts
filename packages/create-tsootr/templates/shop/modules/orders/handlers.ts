import { timingSafeEqual } from 'node:crypto'
import { Money, UnauthorizedError } from '@tsootr/core'
import { Database } from '@tsootr/database'
import { type HttpContext, noContent, redirect } from '@tsootr/http'
import { Queue } from '@tsootr/queue'
import { view } from '@tsootr/vue'
import { ProductRepository } from '../catalog'
import { sendOrderConfirmation } from './jobs'
import { OrderRepository } from './repositories'
import { PlaceOrderInput } from './schemas'
import { OrderStatus } from './states'
import OrderPage from './views/order.vue'

/**
 * `POST /orders`: take the stock and record the order in one transaction, then show it. The confirmation mail is
 * queued in the same transaction, so it is sent only if the order exists.
 */
export async function placeOrder({ get, request }: HttpContext) {
  const input = await request.validate(PlaceOrderInput)
  const order = await get(Database).transaction(async () => {
    const product = await get(ProductRepository).take(input.productId, input.quantity)
    const order = await get(OrderRepository).create({
      productId: product.id,
      productName: product.name,
      quantity: input.quantity,
      total: Money.of(product.price, product.currency).multiply(input.quantity).amount,
      currency: product.currency,
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
    })
    await get(Queue).dispatch(sendOrderConfirmation, { orderId: order.id })
    return order
  })
  return redirect().route('orders.show', { ref: order.ref }).with('success', 'Thank you! Your order is placed.')
}

/** `GET /orders/:ref`: the order, with how to pay. The reference is the secret: it is long and random. */
export async function showOrder({ get, params }: HttpContext) {
  return view(OrderPage, { order: await get(OrderRepository).findByOrFail({ ref: params.ref }) })
}

/**
 * `POST /api/orders/:ref/paid`: the payment provider confirms a payment. Replace the shared secret with the
 * provider's own signature check when you pick one (M-Pesa, a card processor…).
 */
export async function markPaid({ app, get, params, request }: HttpContext) {
  const secret = app.config<string | undefined>('shop.paymentsSecret')
  const given = request.header('x-payments-secret') ?? ''
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret)))
    throw new UnauthorizedError()
  const order = await get(OrderRepository).findByOrFail({ ref: params.ref })
  await get(OrderRepository).transition(order.id, 'status', OrderStatus, 'paid')
  return noContent()
}
