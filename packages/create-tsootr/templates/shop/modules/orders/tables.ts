import { amount, currency, id, integer, type Row, shortCode, table, text, timestamps, uuid } from '@tsootr/database'
import { OrderStatus } from './states'

/**
 * The `orders` table. The product's name and the total are copied when the order is placed, so a later price change
 * does not change what the customer agreed to pay.
 */
export const orders = table('orders', {
  id: id(),
  ref: shortCode('ORD'),
  productId: uuid(),
  productName: text(),
  quantity: integer(),
  total: amount(),
  currency: currency(),
  name: text(),
  phone: text(),
  email: text().nullable(),
  status: text().oneOf(OrderStatus.values).default('pending'),
  ...timestamps(),
})

export type Order = Row<typeof orders>
