import { Clock, v } from '@tsootr/core'
import { Mailer } from '@tsootr/mail'
import { defineJob } from '@tsootr/queue'
import { ProductRepository } from '../catalog'
import { orderPlaced } from './mail'
import { OrderRepository } from './repositories'
import { OrderStatus } from './states'

/** Mail the confirmation of an order, when the customer gave an email. */
export const sendOrderConfirmation = defineJob({
  name: 'orders.send_confirmation',
  payload: v.object({ orderId: v.string() }),
  async handle(ctx, { orderId }) {
    const order = await ctx.get(OrderRepository).find(orderId)
    if (order?.email) await ctx.get(Mailer).send(orderPlaced, { order }, { to: order.email })
  },
})

/** How long an order may stay unpaid before its stock goes back on sale. */
const UNPAID_FOR_MS = 24 * 60 * 60 * 1000

/** Cancel the orders left unpaid for a day, and put their stock back (run hourly by the schedule). */
export const cancelUnpaidOrders = defineJob({
  name: 'orders.cancel_unpaid',
  async handle(ctx) {
    const cutoff = new Date(ctx.get(Clock).now().getTime() - UNPAID_FOR_MS)
    // one transaction per order: the status and the stock change together
    for (const order of await ctx.get(OrderRepository).unpaidSince(cutoff))
      await ctx
        .get(OrderRepository)
        .transition(order.id, 'status', OrderStatus, 'cancelled', (o) =>
          ctx.get(ProductRepository).putBack(o.productId, o.quantity),
        )
  },
})
