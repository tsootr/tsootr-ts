import { arg, Command, defineModule } from '@tsootr/core'

/** Prints the greeting from the environment, to show which .env files were read. */
export class GreetCommand extends Command {
  static signature = 'invoices:greet'
  static description = 'Say hello'
  static args = { name: arg.string() }
  handle({ name }: Command.Args<typeof GreetCommand>) {
    this.line(`${this.app.config('greeting')}, ${name}`)
    return 0
  }
}

export const invoices = defineModule({ name: 'invoices', commands: [GreetCommand] })
