import { auth } from '@tsootr/auth'
import { routes } from '@tsootr/http'
import { addCustomer, listCustomers } from './handlers'

/** The customer pages, in the `web` group, for signed-in users only. */
export default routes(
  '/customers',
  (r) => {
    r.get('/', listCustomers).name('customers.index')
    r.post('/', addCustomer).name('customers.add')
  },
  { middleware: [auth()] },
)
