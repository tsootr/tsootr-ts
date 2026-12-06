import { seeder } from '@tsootr/database'
import { ServiceFactory } from './factories'

/** Demo services for development: `tsootr db:seed`. */
export default seeder(async () => {
  await ServiceFactory.create({ slug: 'haircut', name: 'Haircut', minutes: 30, price: 80_000n })
  await ServiceFactory.create({ slug: 'braids', name: 'Braids', minutes: 180, price: 350_000n })
  await ServiceFactory.create({ slug: 'manicure', name: 'Manicure', minutes: 45, price: 120_000n })
})
