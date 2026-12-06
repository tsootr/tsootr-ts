import { factory } from '@tsootr/database'
import { services } from './tables'

/** Services for tests and seeders: `await ServiceFactory.create({ minutes: 60 })`. */
export const ServiceFactory = factory(services, ({ seq }) => ({
  slug: `service-${seq}`,
  name: `Service ${seq}`,
  minutes: 30,
  price: 50_000n,
  currency: 'KES',
}))
