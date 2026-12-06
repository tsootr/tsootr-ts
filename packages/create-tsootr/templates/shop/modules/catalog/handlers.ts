import type { HttpContext } from '@tsootr/http'
import { view } from '@tsootr/vue'
import { ProductRepository } from './repositories'
import ProductsPage from './views/index.vue'
import ProductPage from './views/product.vue'

/** `GET /`: the products on sale. */
export async function listProducts({ get }: HttpContext) {
  return view(ProductsPage, { products: await get(ProductRepository).onSale() })
}

/** `GET /products/:slug`: one product, with the order form. A product off sale is a 404. */
export async function showProduct({ get, params }: HttpContext) {
  const product = await get(ProductRepository).findByOrFail({ slug: params.slug, active: true })
  return view(ProductPage, { product })
}
