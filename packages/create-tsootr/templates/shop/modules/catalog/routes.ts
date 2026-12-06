import { routes } from '@tsootr/http'
import { listProducts, showProduct } from './handlers'

/** The shop's pages, in the `web` group (sessions, CSRF). */
export default routes('/', (r) => {
  r.get('/', listProducts).name('products.index')
  r.get('/products/:slug', showProduct).name('products.show')
})
