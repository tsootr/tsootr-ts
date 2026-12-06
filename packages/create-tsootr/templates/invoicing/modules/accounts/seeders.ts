import { seeder } from '@tsootr/database'
import { UserFactory } from './factories'

/** A user for development: `owner@example.test`, password `password`. Never seed production. */
export default seeder(async () => {
  await UserFactory.create({ name: 'Owner', email: 'owner@example.test' })
})
