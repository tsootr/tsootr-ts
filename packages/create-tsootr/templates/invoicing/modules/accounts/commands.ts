import { Hash } from '@tsootr/auth'
import { arg, Command, flag } from '@tsootr/core'
import { UserRepository } from './repositories'

/**
 * `tsootr accounts:create-user owner@example.com --name "Amina Otieno"`: a user who may sign in, with a random
 * password printed once. The way to make the first user of a new deployment.
 */
export class CreateUserCommand extends Command {
  static signature = 'accounts:create-user'
  static description = 'Create a user who may sign in, with a random password'
  static args = {
    email: arg.string().describe('their email, to sign in with'),
    name: flag.string().optional().describe('their name (default: the email)'),
  }

  async handle({ email, name }: Command.Args<typeof CreateUserCommand>) {
    const users = this.app.resolve(UserRepository)
    if (await users.findBy({ email })) {
      this.error(`${email} already has an account`)
      return 1
    }
    const password = Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64url')
    await users.create({ email, name: name ?? email, passwordHash: await this.app.resolve(Hash).make(password) })
    this.success(`${email} can sign in with the password: ${password}`)
    this.line('  It is shown only now. Keep it in a password manager.')
    return 0
  }
}
