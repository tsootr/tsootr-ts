import { id, type Row, table, text, timestamps } from '@tsootr/database'

/** The `users` table: who may sign in. Passwords are stored only as a hash (argon2id, by @tsootr/auth). */
export const users = table('users', {
  id: id(),
  name: text(),
  email: text().unique(),
  passwordHash: text(),
  ...timestamps(),
})

export type User = Row<typeof users>
