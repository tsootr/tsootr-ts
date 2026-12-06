import { expect, test } from 'bun:test'
import { Application, Command, defineModule, fromModules, ServiceProvider, token } from '../src'

const COUNT = token<number>('shared.count')

class SharedProvider extends ServiceProvider {
  register() {
    this.app.instance(COUNT, (this.app.has(COUNT) ? this.app.resolve(COUNT) : 0) + 1)
  }
}
class InvoicesProvider extends ServiceProvider {}
class ExportCommand extends Command {
  static signature = 'invoices:export'
  handle() {}
}

test('defineModule: kebab-case names; fromModules collects a role in module order', () => {
  expect(() => defineModule({ name: 'Invoices' })).toThrow('must be kebab-case')
  const invoices = defineModule({ name: 'invoices', commands: [ExportCommand], providers: [InvoicesProvider] })
  const stock = defineModule({ name: 'stock-counts', providers: [SharedProvider] })
  expect(fromModules([invoices, stock], 'providers')).toEqual([InvoicesProvider, SharedProvider])
  expect(fromModules([invoices, stock], 'commands')).toEqual([ExportCommand])
})

test("the app adds the modules' providers after its own, once; a module listed twice is refused", () => {
  const a = defineModule({ name: 'a', providers: [SharedProvider] })
  const b = defineModule({ name: 'b', providers: [SharedProvider] })
  const app = new Application({ modules: [a, b] }).useProviders([SharedProvider]).registerProviders()
  expect(app.resolve(COUNT)).toBe(1)
  expect(app.modules.map((m) => m.name)).toEqual(['a', 'b'])
  expect(() => new Application({ modules: [a, a] })).toThrow('The module "a" is listed twice')
})
