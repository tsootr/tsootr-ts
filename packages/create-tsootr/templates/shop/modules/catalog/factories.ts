import { factory } from '@tsootr/database'
import { products } from './tables'

/** Products for tests and seeders: `await ProductFactory.create({ stock: 1 })`. */
export const ProductFactory = factory(products, ({ seq }) => ({
  slug: `product-${seq}`,
  name: `Product ${seq}`,
  price: 150_000n,
  currency: 'KES',
  stock: 10,
}))
