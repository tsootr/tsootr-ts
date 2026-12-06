import { factory } from '@tsootr/database'
import { todos } from './tables'

/** Todos for tests and seeders: `await TodoFactory.create({ dueOn: '2027-03-01' })`. */
export const TodoFactory = factory(todos, ({ seq }) => ({
  title: `Todo ${seq}`,
}))
