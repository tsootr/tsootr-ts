import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { arg, Command, type CommandClass, flag, names } from '@tsootr/core'

const STUBS = join(import.meta.dir, '../../stubs')
const MARKER = /^export const modules: ModuleDefinition\[\] = \[$/m

/**
 * Add a module to `modules/index.ts` (created if missing): one import, one list entry. Returns false when the
 * file was edited by hand into a shape this does not recognise; it then says what to add.
 */
export function registerModule(root: string, module: string, exportName: string): 'added' | 'present' | 'manual' {
  const path = join(root, 'modules/index.ts')
  if (!existsSync(path)) writeFileSync(path, readFileSync(join(STUBS, 'modules-index.stub'), 'utf8'))
  let text = readFileSync(path, 'utf8')
  const line = `import { ${exportName} } from './${module}'`
  if (text.includes(line)) return 'present'
  const list = MARKER.exec(text)
  if (!list) return 'manual'
  const end = text.indexOf('\n]', list.index)
  if (end === -1) return 'manual'
  text = `${text.slice(0, end)}\n  ${exportName},${text.slice(end)}`
  const imports = [...text.matchAll(/^import .*$/gm)]
  const at = imports.length ? (imports.at(-1)?.index ?? 0) + (imports.at(-1)?.[0].length ?? 0) : 0
  writeFileSync(path, `${text.slice(0, at)}\n${line}${text.slice(at)}`)
  return 'added'
}

/** `tsootr make:module <name>`: `modules/<name>/index.ts`, listed in `modules/index.ts`. */
export class MakeModuleCommand extends Command {
  static signature = 'make:module'
  static description = 'Create a module and list it in modules/index.ts'
  static boot = false
  static args = { name: arg.string().describe('kebab-case, e.g. invoices or stock-counts'), force: flag.boolean() }

  handle({ name, force }: Command.Args<typeof MakeModuleCommand>) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) {
      this.error(`Module names are kebab-case: "${name}" → e.g. ${names(name).kebab}`)
      return 2
    }
    const n = names(name)
    if (!this.generate(STUBS, 'module.stub', `modules/${name}/index.ts`, { ...n, name }, force) && !force) return 1
    const result = registerModule(this.app.rootDir, name, n.camel)
    if (result === 'added')
      this.success(`listed in ${relative(this.app.rootDir, join(this.app.rootDir, 'modules/index.ts'))}`)
    if (result === 'manual')
      this.warn(`add it to modules/index.ts yourself: import { ${n.camel} } from './${name}', then list ${n.camel}`)
    return 0
  }
}

const moduleArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. ExportInvoices'),
  force: flag.boolean(),
}

/** `make:<kind> <module> <Name>`: one file under `modules/<module>/<role>/` from `stubs/<kind>.stub`. */
const make = (
  kind: string,
  role: string,
  description: string,
  options: {
    suffix?: string
    file?: (n: ReturnType<typeof names>) => string
    vars?: (module: string, n: ReturnType<typeof names>) => Record<string, string>
  } = {},
): CommandClass =>
  class extends Command {
    static signature = `make:${kind}`
    static description = description
    static boot = false
    static args = moduleArgs
    handle({ module, name, force }: Command.Args<{ args: typeof moduleArgs }>) {
      if (!this.requireModule(module)) return 1
      const n = names(name, options.suffix ?? kind)
      const file = options.file?.(n) ?? `${n.file}.ts`
      const vars = { ...n, module, ...options.vars?.(module, n) }
      return this.generate(STUBS, `${kind}.stub`, `modules/${module}/${role}/${file}`, vars, force) ? 0 : 1
    }
  }

const snakeModule = (module: string) => module.replace(/-/g, '_')

export const makeCommands: CommandClass[] = [
  MakeModuleCommand,
  make('command', 'commands', 'Create a console command', {
    vars: (module, n) => ({ signature: `${module}:${n.kebab}` }),
  }),
  make('provider', 'providers', 'Create a service provider'),
  make('event', 'events', 'Create an event', {
    suffix: '',
    vars: (module, n) => ({ eventName: `${snakeModule(module)}.${n.snake}` }),
  }),
  make('schema', 'schemas', 'Create a validation schema (exported as JSON Schema too)', { suffix: '' }),
  make('test', 'tests', 'Create a test file', { suffix: '', file: (n) => `${n.kebab}.test.ts` }),
]
