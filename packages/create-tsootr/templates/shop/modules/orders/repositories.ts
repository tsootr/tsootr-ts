import { lt, Repository } from '@tsootr/database'
import { type Order, orders } from './tables'

/** Queries on `orders`. */
export class OrderRepository extends Repository(orders) {
  /** Orders still pending that were placed before `cutoff`. */
  unpaidSince(cutoff: Date): Promise<Order[]> {
    return this.where({ status: 'pending', createdAt: lt(cutoff) }).all()
  }
}
