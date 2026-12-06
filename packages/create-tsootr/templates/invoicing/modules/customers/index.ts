import { defineModule } from '@tsootr/core'
import routes from './routes'

/** Customers: who invoices go to. */
export const customers = defineModule({ name: 'customers', routes })

export { CustomerRepository } from './repositories'
export type { Customer } from './tables'
