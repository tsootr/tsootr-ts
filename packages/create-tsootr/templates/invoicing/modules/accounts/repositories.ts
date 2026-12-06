import { Repository } from '@tsootr/database'
import { users } from './tables'

/** Queries on `users`. @tsootr/auth finds users through it (`config/app.ts` → `auth.users`). */
export class UserRepository extends Repository(users) {}
