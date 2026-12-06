import { factory } from '@tsootr/database'
import { users } from './tables'

/** The password of every factory user: `password`. */
const HASH = await Bun.password.hash('password')

/** Users for tests and seeders: `await UserFactory.create()` signs in with `password`. */
export const UserFactory = factory(users, ({ seq }) => ({
  name: `User ${seq}`,
  email: `user${seq}@example.test`,
  passwordHash: HASH,
}))
