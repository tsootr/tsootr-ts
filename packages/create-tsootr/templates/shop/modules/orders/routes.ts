import { routes } from '@tsootr/http'
import { markPaid, placeOrder, showOrder } from './handlers'

/** The order pages, in the `web` group (sessions, CSRF). */
const pages = routes('/orders', (r) => {
  r.post('/', placeOrder).name('orders.place')
  r.get('/:ref', showOrder).name('orders.show')
})

/** What the payment provider calls, in the `api` group: no session or CSRF, a shared secret instead. */
const api = routes('/api/orders', (r) => r.post('/:ref/paid', markPaid).name('orders.paid'), { group: 'api' })

export default [pages, api]
