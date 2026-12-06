import { test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { ProductFactory } from '../factories'

const t = testApp({ create: createApp })

test('the shop lists the products on sale, with their prices', async () => {
  await ProductFactory.create({ name: 'Sisal basket', price: 350_000n, currency: 'KES' })
  await ProductFactory.create({ name: 'Old stock', active: false })
  await t.get('/').assertOk().assertSee('Sisal basket').assertSee('3,500.00').assertDontSee('Old stock')
})

test('a product page has the order form, as an island; a product off sale is a 404', async () => {
  const product = await ProductFactory.create({ slug: 'sisal-basket', name: 'Sisal basket' })
  await t.get('/products/sisal-basket').assertOk().assertSee(product.name).assertSee('data-island="catalog/order-form"')
  await ProductFactory.create({ slug: 'gone', active: false })
  await t.get('/products/gone').assertNotFound()
})
