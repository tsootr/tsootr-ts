import { Repository } from '@tsootr/database'
import { type Customer, customers } from './tables'

/** Queries on `customers`. */
export class CustomerRepository extends Repository(customers) {
  /** Every customer, by name. */
  byName(): Promise<Customer[]> {
    return this.query().orderBy('name').all()
  }
}
