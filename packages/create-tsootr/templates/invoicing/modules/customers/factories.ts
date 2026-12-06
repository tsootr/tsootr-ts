import { factory } from '@tsootr/database'
import { customers } from './tables'

/** Customers for tests and seeders. */
export const CustomerFactory = factory(customers, ({ seq }) => ({
  name: `Customer ${seq}`,
  email: `customer${seq}@example.test`,
}))
