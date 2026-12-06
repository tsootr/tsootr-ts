import { seeder } from '@tsootr/database'
import { CustomerFactory } from './factories'

/** Demo customers for development: `tsootr db:seed`. */
export default seeder(async () => {
  await CustomerFactory.create({ name: 'Savannah Logistics Ltd', email: 'accounts@savannah.example.test' })
  await CustomerFactory.create({ name: 'Mama Njeri Café', email: 'njeri@example.test', phone: '+254712345678' })
})
