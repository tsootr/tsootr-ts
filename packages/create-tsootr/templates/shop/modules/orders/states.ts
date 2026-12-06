import { states } from '@tsootr/core'

/**
 * Where an order can go: paid or cancelled while pending, then shipped. `OrderStatus.assert()` refuses anything else
 * with a 409 (`order.invalid_transition`).
 */
export const OrderStatus = states(
  { pending: ['paid', 'cancelled'], paid: ['shipped'], shipped: [], cancelled: [] },
  { name: 'order' },
)
export type OrderStatus = typeof OrderStatus.type
