import { seeder } from '@tsootr/database'
import { TodoFactory } from './factories'

/** Demo data for development: `tsootr db:seed`. */
export default seeder(async () => {
  await TodoFactory.createMany(3)
  await TodoFactory.create({ title: 'Pay the electricity bill', dueOn: new Date().toISOString().slice(0, 10) })
})
