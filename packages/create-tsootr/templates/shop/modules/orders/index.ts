import { defineModule } from '@tsootr/core'
import { cancelUnpaidOrders, sendOrderConfirmation } from './jobs'
import { orderPlaced } from './mail'
import routes from './routes'
import schedule from './schedule'

/** Orders: placing them, paying them, and cancelling the ones left unpaid. Uses the catalog through its index. */
export const orders = defineModule({
  name: 'orders',
  routes,
  jobs: [sendOrderConfirmation, cancelUnpaidOrders],
  schedule,
  mails: [orderPlaced],
})

export { OrderRepository } from './repositories'
export type { Order } from './tables'
