import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, ConsoleIO, Logger } from '@tsootr/core'
import { BufferedIO, CliKernel, type DoctorReport, registerModule, validateManifest } from '../src'

const FIXTURE = join(import.meta.dir, 'fixture/app')
const BIN = join(import.meta.dir, '../src/bin.ts')

/** Run the real binary in a folder, without Bun's own .env loading (as the shebang does). */
async function tsootr(cwd: string, ...args: string[]) {
  const env = { ...process.env } as Record<string, string | undefined>
  for (const k of ['TSOOTR_ENV', 'FIXTURE_GREETING', 'NODE_ENV', 'TSOOTR_APP_KEY']) delete env[k]
  const proc = Bun.spawn([process.execPath, '--no-env-file', BIN, ...args], {
    cwd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { out, err, code }
}

/** A kernel over a bare app in `root`, its output captured. */
function kernelIn(root: string) {
  const app = new Application({ root })
  const io = new BufferedIO()
  app.instance(ConsoleIO, io).singleton(Logger, () => Logger.null())
  return { kernel: new CliKernel(app), io }
}

describe('the binary (RFC 0009 §4)', () => {
  test('main.ts builds the app; .env, then .env.<TSOOTR_ENV>; --env selects; module commands run', async () => {
    expect(await tsootr(FIXTURE, 'invoices:greet', 'Ada')).toMatchObject({ out: 'Hello, Ada\n', code: 0 })
    expect(await tsootr(FIXTURE, 'invoices:greet', 'Ada', '--env=test')).toMatchObject({
      out: 'Salama, Ada\n',
      code: 0,
    })
    expect((await tsootr(FIXTURE, 'invoices:greet', 'Ada', '--env', 'test')).out).toBe('Salama, Ada\n')
  })

  test('exit codes: 2 for usage errors, 3 for configuration errors', async () => {
    const unknown = await tsootr(FIXTURE, 'invoices:gret')
    expect(unknown.code).toBe(2)
    expect(unknown.err).toContain('Did you mean: invoices:greet?')
    expect((await tsootr(FIXTURE, 'invoices:greet', 'Ada', '--loud')).code).toBe(2)
    expect((await tsootr(FIXTURE, 'invoices:greet')).code).toBe(2) // missing argument
    const production = await tsootr(FIXTURE, 'about', '--env=production') // no .env read: FIXTURE_GREETING missing
    expect(production.code).toBe(3)
    expect(production.err).toContain('FIXTURE_GREETING')
  })

  test('--help, --json, list and about', async () => {
    expect((await tsootr(FIXTURE, 'invoices:greet', '--help')).out).toContain('Usage: tsootr invoices:greet <name>')
    const list = JSON.parse((await tsootr(FIXTURE, 'list', '--json')).out) as { name: string }[]
    expect(list.map((c) => c.name)).toEqual(expect.arrayContaining(['doctor', 'dev', 'make:module', 'invoices:greet']))
    expect(JSON.parse((await tsootr(FIXTURE, '--version', '--json')).out)).toMatchObject({
      kit: 'ts',
      modules: ['invoices'],
    })
  })

  test('doctor --json: the shared shape; the manifest, layout and key checks', async () => {
    const { out, code } = await tsootr(FIXTURE, 'doctor', '--json')
    const report = JSON.parse(out) as DoctorReport
    expect(code).toBe(1) // modules/stray has routes as a file and a folder
    expect(report).toMatchObject({
      ok: false,
      kit: 'ts',
      spec: '0',
      env: 'development',
      app: { name: 'fixture-shop' },
      processes: [
        { name: 'web', command: 'tsootr serve' },
        { name: 'worker', command: 'tsootr queue:work --queue=default' },
      ],
      modules: [
        { name: 'invoices', listed: true, roles: ['jobs'] },
        { name: 'stray', listed: false, roles: ['routes'] },
      ],
    })
    const statuses = report.checks.map((c) => `${c.name}:${c.status}:${c.message}`)
    expect(statuses).toEqual(
      expect.arrayContaining([
        'manifest:ok:tsootr.toml is valid (2 processes)',
        'config:warn:TSOOTR_APP_KEY is not set: run `tsootr key:generate`',
        'layout:warn:modules/stray/ is not listed in main.ts (modules/index.ts)',
        'layout:fail:modules/stray: "routes" is both a file and a folder',
      ]),
    )
  })
})

describe('kernel', () => {
  test('outside an app: list works; a command needing a module explains', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tsootr-cli-'))
    const { kernel, io } = kernelIn(root)
    expect(await kernel.run(['make:command', 'billing', 'Export'])).toBe(1)
    expect(io.out).toContain('No module "billing" (modules/billing/). Create it with make:module billing')
    rmSync(root, { recursive: true, force: true })
  })
})

describe('generators', () => {
  const root = mkdtempSync(join(tmpdir(), 'tsootr-make-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  test('make:module creates the module and keeps modules/index.ts', async () => {
    expect(await kernelIn(root).kernel.run(['make:module', 'invoices'])).toBe(0)
    expect(await kernelIn(root).kernel.run(['make:module', 'stock-counts'])).toBe(0)
    expect(read('modules/stock-counts/index.ts')).toContain(
      "export const stockCounts = defineModule({\n  name: 'stock-counts',",
    )
    expect(read('modules/index.ts')).toBe(`import type { ModuleDefinition } from '@tsootr/core'
import { invoices } from './invoices'
import { stockCounts } from './stock-counts'

/** The app's modules, in order (RFC 0002: listed, never discovered). \`tsootr make:module\` keeps this list. */
export const modules: ModuleDefinition[] = [
  invoices,
  stockCounts,
]
`)
    expect(registerModule(root, 'invoices', 'invoices')).toBe('present')
    const { kernel, io } = kernelIn(root)
    expect(await kernel.run(['make:module', 'Bad_Name'])).toBe(2)
    expect(io.out).toContain('kebab-case')
  })

  test('a hand-edited modules/index.ts is left alone, with instructions', async () => {
    const other = mkdtempSync(join(tmpdir(), 'tsootr-make-'))
    mkdirSync(join(other, 'modules'))
    writeFileSync(join(other, 'modules/index.ts'), 'export const modules = [...core, ...extra]\n')
    const { kernel, io } = kernelIn(other)
    expect(await kernel.run(['make:module', 'loyalty'])).toBe(0)
    expect(io.out).toContain("add it to modules/index.ts yourself: import { loyalty } from './loyalty'")
    rmSync(other, { recursive: true, force: true })
  })

  test('make:command, make:event, make:provider, make:schema, make:test', async () => {
    for (const args of [
      ['make:command', 'invoices', 'ExportInvoices'],
      ['make:event', 'invoices', 'InvoicePaid'],
      ['make:provider', 'invoices', 'Invoices'],
      ['make:schema', 'invoices', 'Invoice'],
      ['make:test', 'invoices', 'Totals'],
    ])
      expect(await kernelIn(root).kernel.run(args)).toBe(0)
    expect(read('modules/invoices/commands/export-invoices-command.ts')).toContain(
      "static signature = 'invoices:export-invoices'",
    )
    expect(read('modules/invoices/events/invoice-paid.ts')).toContain(
      "export class InvoicePaid extends Event<{ id: string }>('invoices.invoice_paid') {}",
    )
    expect(read('modules/invoices/providers/invoices-provider.ts')).toContain('export class InvoicesProvider')
    expect(read('modules/invoices/schemas/invoice.ts')).toContain('export const invoiceSchema = v.object')
    expect(existsSync(join(root, 'modules/invoices/tests/totals.test.ts'))).toBe(true)
    const again = kernelIn(root)
    expect(await again.kernel.run(['make:event', 'invoices', 'InvoicePaid'])).toBe(1) // never overwrites
    expect(again.io.out).toContain('exists (use --force to overwrite)')
  })

  test('a generator refuses a folder when the role is a file (RFC 0002 rule 1), and says how to fix it', async () => {
    writeFileSync(join(root, 'modules/invoices/commands.ts'), 'export {}\n')
    const { kernel, io } = kernelIn(root)
    expect(await kernel.run(['make:command', 'invoices', 'Archive'])).toBe(1)
    expect(io.out).toContain('modules/invoices/commands.ts exists, so modules/invoices/commands/ cannot')
    expect(io.out).toContain('Move modules/invoices/commands.ts to modules/invoices/commands/index.ts')
    expect(existsSync(join(root, 'modules/invoices/commands/archive-command.ts'))).toBe(false)
    rmSync(join(root, 'modules/invoices/commands.ts'))
  })
})

describe('tsootr.toml (RFC 0004)', () => {
  const valid = { app: { name: 'acme-shop', kit: 'ts' }, processes: { web: { command: 'tsootr serve', port: 3000 } } }

  test('a valid manifest has no problems', () => {
    expect(validateManifest(valid)).toEqual([])
  })

  test('errors: required fields, patterns, unknown tables; warnings: unknown keys, secret-looking env', () => {
    const problems = validateManifest({
      app: { name: 'Acme Shop', kit: 'java', region: 'eu-west', colour: 'red' },
      processes: { web: { command: '', port: 70000, health: 'health', scale: { min: -1 }, replicas: 2 } },
      env: { STRIPE_SECRET: 'x', lower: 'y' },
      extras: {},
    })
    expect(problems).toEqual(
      expect.arrayContaining([
        { level: 'error', message: 'unknown table [extras]' },
        { level: 'warn', message: 'unknown key app.colour' },
        { level: 'error', message: expect.stringContaining('app.name is required') },
        { level: 'error', message: 'app.kit must be one of ts, rust, python, go, cpp' },
        { level: 'error', message: expect.stringContaining('app.region must be one of') },
        { level: 'error', message: 'processes.web.command is required' },
        { level: 'error', message: 'processes.web.port must be a port number' },
        { level: 'error', message: 'processes.web.health must be a path' },
        { level: 'error', message: 'processes.web.scale.min must be an integer ≥ 0' },
        { level: 'warn', message: 'unknown key processes.web.replicas' },
        { level: 'warn', message: expect.stringContaining('env.STRIPE_SECRET looks like a secret') },
        { level: 'error', message: 'env.lower: variable names are UPPER_SNAKE_CASE' },
      ]),
    )
    expect(validateManifest({ app: { name: 'acme', kit: 'ts' } })).toContainEqual({
      level: 'error',
      message: 'at least one [processes.<name>] is required',
    })
  })
})
