import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Application, type Command, ConsoleIO } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { Database, databaseCommands } from '../src'

// inside the workspace, so the generated files can import @tsootr/database
const root = join(import.meta.dir, '.tmp-generators')
mkdirSync(join(root, 'modules/stock'), { recursive: true })
afterAll(() => rmSync(root, { recursive: true, force: true }))

const run = (signature: string, args: Record<string, unknown>) => {
  const app = new Application({ root }).instance(
    ConsoleIO,
    new (class extends ConsoleIO {
      override write() {}
    })(),
  )
  const cmd = databaseCommands.find((c) => c.signature === signature) as unknown as new () => Command
  return runInContext({ app, scope: app.createScope() }, () =>
    (new cmd() as unknown as { handle(a: unknown): unknown }).handle(args),
  )
}

test('make:table and make:repository: the generated repository is built with the Database', async () => {
  expect(run('make:table', { module: 'stock', name: 'Product', force: false })).toBe(0)
  expect(run('make:repository', { module: 'stock', name: 'Product', force: false })).toBe(0)
  const { ProductRepository } = await import(join(root, 'modules/stock/repositories/product-repository.ts'))
  const db = { marker: true } as unknown as Database
  const repository = new Application().instance(Database, db).createScope().resolve(ProductRepository) as {
    db: unknown
  }
  expect(repository.db).toBe(db)
})
