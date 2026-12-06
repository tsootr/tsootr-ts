import { defineModule } from '@tsootr/core'
import { CreateUserCommand } from './commands'
import routes from './routes'

/** Accounts: the people who may sign in, and signing in and out. */
export const accounts = defineModule({ name: 'accounts', routes, commands: [CreateUserCommand] })

export { UserRepository } from './repositories'
export type { User } from './tables'
