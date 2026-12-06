import { Repository } from '@tsootr/database'
import { ValidationError } from '@tsootr/validation'
import { type Product, products } from './tables'

/** Queries on `products`, and the stock changes orders make. */
export class ProductRepository extends Repository(products) {
  /** The products on sale, by name. */
  onSale(): Promise<Product[]> {
    return this.where({ active: true }).orderBy('name').all()
  }

  /**
   * Take `quantity` from the stock. Call it in a transaction: the row stays locked until it commits, so two orders
   * for the last item cannot both succeed. Not enough stock is a validation error on `quantity`.
   */
  async take(productId: string, quantity: number): Promise<Product> {
    const product = await this.lockForUpdate(productId)
    if (product.stock < quantity)
      throw new ValidationError({ quantity: product.stock ? `Only ${product.stock} left` : 'Sold out' })
    return this.update(product.id, { stock: product.stock - quantity })
  }

  /** Put `quantity` back in stock (a cancelled order). */
  async putBack(productId: string, quantity: number): Promise<void> {
    const product = await this.lockForUpdate(productId)
    await this.update(product.id, { stock: product.stock + quantity })
  }
}
