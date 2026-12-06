import { defineModule } from '@tsootr/core'
import routes from './routes'

/** The catalog: the products and their stock. Other modules use what this file exports, never its other files. */
export const catalog = defineModule({ name: 'catalog', routes })

export { ProductRepository } from './repositories'
export type { Product } from './tables'
