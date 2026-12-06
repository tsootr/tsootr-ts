import { seeder } from '@tsootr/database'
import { ProductFactory } from './factories'

/** Demo products for development: `tsootr db:seed`. */
export default seeder(async () => {
  await ProductFactory.create({
    slug: 'kikoi-beach-towel',
    name: 'Kikoi beach towel',
    description: 'Hand-woven cotton, 100 × 180 cm.',
    price: 180_000n,
    stock: 12,
  })
  await ProductFactory.create({
    slug: 'sisal-basket',
    name: 'Sisal basket',
    description: 'Woven in Machakos. Medium, with leather handles.',
    price: 350_000n,
    stock: 4,
  })
  await ProductFactory.create({ slug: 'soapstone-bowl', name: 'Soapstone bowl', price: 95_000n, stock: 0 })
})
