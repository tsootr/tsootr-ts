import { join } from 'node:path'
import { arg, Command, flag, names } from '@tsootr/core'

const STUBS = join(import.meta.dir, '../stubs')

const makeArgs = {
  module: arg.string().describe('e.g. bookings (ui for app-wide components)'),
  name: arg.string().describe('e.g. show, or admin/show'),
  force: flag.boolean(),
}

/** `tsootr make:view <module> <name>` → `modules/<module>/views/<name>.vue`: a page with typed props (RFC 0012 §1). */
export class MakeViewCommand extends Command {
  static signature = 'make:view'
  static description = 'Create a page (modules/<module>/views/…)'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (!this.requireModule(module)) return 1
    const n = names(name)
    return this.generate(STUBS, 'view.stub', `modules/${module}/views/${n.file}.vue`, n, force) ? 0 : 1
  }
}

/**
 * `tsootr make:component <module> <name>` → `modules/<module>/components/<name>.vue`, or `ui/components/<name>.vue`
 * for the module `ui`: static where used, an island where used with `hydrate` (RFC 0012 §1).
 */
export class MakeComponentCommand extends Command {
  static signature = 'make:component'
  static description = 'Create a component (modules/<module>/components/… or ui/components/…)'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (module !== 'ui' && !this.requireModule(module)) return 1
    const n = names(name)
    const target = module === 'ui' ? `ui/components/${n.file}.vue` : `modules/${module}/components/${n.file}.vue`
    return this.generate(STUBS, 'component.stub', target, n, force) ? 0 : 1
  }
}
