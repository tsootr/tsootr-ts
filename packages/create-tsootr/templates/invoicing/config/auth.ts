import type { AuthConfig } from '@tsootr/auth'
import type { Env } from './env'

/** Who may sign in: the users of modules/accounts (a lazy import, so config does not load the modules). */
export default (_env: Env) =>
  ({ users: () => import('../modules/accounts').then((m) => m.UserRepository) }) satisfies AuthConfig
