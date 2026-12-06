import { Money } from '@tsootr/core'
import { defineMail, html } from '@tsootr/mail'
import type { Order } from './tables'

type Data = { order: Pick<Order, 'ref' | 'productName' | 'quantity' | 'total' | 'currency' | 'name'> }

/** The confirmation of an order. Preview it with `tsootr mail:preview`. */
export const orderPlaced = defineMail({
  name: 'orders.placed',
  build: (_ctx, { order }: Data) => ({
    subject: `Order ${order.ref}`,
    html: html`<p>Thank you, ${order.name}.</p>
      <p>${order.quantity} × ${order.productName}: <strong>${Money.of(order.total, order.currency).format()}</strong></p>
      <p>Your order reference is <strong>${order.ref}</strong>. We hold it for 24 hours while you pay.</p>`,
  }),
  preview: () => ({
    order: {
      ref: 'ORD-7K2Q9F',
      productName: 'Sisal basket',
      quantity: 2,
      total: 700_000n,
      currency: 'KES',
      name: 'Amina',
    },
  }),
})
