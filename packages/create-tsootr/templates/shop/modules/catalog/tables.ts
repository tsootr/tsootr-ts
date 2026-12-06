import { amount, boolean, currency, id, integer, type Row, table, text, timestamps } from '@tsootr/database'

/** The `products` table. `price` is in minor units of `currency` (cents): never a float. */
export const products = table('products', {
  id: id(),
  slug: text().unique(),
  name: text(),
  description: text().default(''),
  price: amount(),
  currency: currency(),
  stock: integer().default(0),
  active: boolean().default(true),
  ...timestamps(),
})

export type Product = Row<typeof products>
