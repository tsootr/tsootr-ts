import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { arg, COMMANDS, Command, type CommandClass, flag, fromModules } from '@tsootr/core'
import { doctor } from '../doctor'
import { DevCommand } from '../supervisor'
import { makeCommands } from './make'

const VERSION: string = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')).version

/** `tsootr list`: every verb, grouped by prefix. */
export class ListCommand extends Command {
  static signature = 'list'
  static description = 'List the commands'
  static boot = false

  handle() {
    this.app.registerProviders()
    const all: CommandClass[] = [
      ...builtinCommands,
      ...(this.app.taggedTokens(COMMANDS) as CommandClass[]),
      ...fromModules(this.app.modules, 'commands'),
    ]
    const commands = [...new Map(all.map((c) => [c.signature, c])).values()].sort(
      (a, b) =>
        Number(a.signature.includes(':')) - Number(b.signature.includes(':')) || a.signature.localeCompare(b.signature),
    )
    if (this.io.json)
      return this.line(JSON.stringify(commands.map((c) => ({ name: c.signature, description: c.description ?? '' }))))
    this.line(`Tsootr Kit TS ${VERSION}\n\nUsage: tsootr <command> [arguments] [--env <name>] [--json] [--help]\n`)
    let group: string | undefined
    for (const c of commands) {
      const g = c.signature.includes(':') ? (c.signature.split(':')[0] as string) : ''
      if (g !== group) {
        if (g) this.line(`\n${g}`)
        group = g
      }
      this.line(`  ${c.signature.padEnd(24)}${c.description ?? ''}`)
    }
  }
}

/** `tsootr about` (`--version`): versions and environment. */
export class AboutCommand extends Command {
  static signature = 'about'
  static description = 'Kit, runtime and environment versions'
  static boot = false

  handle() {
    const info = {
      kit: 'ts',
      version: VERSION,
      spec: '0',
      bun: Bun.version,
      env: process.env.TSOOTR_ENV || 'development',
      root: this.app.rootDir,
      modules: this.app.modules.map((m) => m.name),
    }
    if (this.io.json) return this.line(JSON.stringify(info))
    for (const [k, v] of Object.entries(info))
      this.line(`${k.padEnd(10)}${Array.isArray(v) ? v.join(', ') || '(none)' : v}`)
  }
}

/** `tsootr key:generate`: a new TSOOTR_APP_KEY (32 random bytes, base64), written to `.env` unless `--show`. */
export class KeyGenerateCommand extends Command {
  static signature = 'key:generate'
  static description = 'Create TSOOTR_APP_KEY in .env'
  static boot = false
  static args = {
    show: flag.boolean().describe('Print the key instead of writing .env'),
    force: flag.boolean().describe('Replace a key already in .env'),
  }

  handle({ show, force }: Command.Args<typeof KeyGenerateCommand>) {
    const key = randomBytes(32).toString('base64')
    if (show) return this.line(key)
    const path = join(this.app.rootDir, '.env')
    const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    if (/^TSOOTR_APP_KEY=.+$/m.test(text) && !force) {
      this.warn(
        '.env already has TSOOTR_APP_KEY (use --force to replace it: data encrypted with it becomes unreadable)',
      )
      return 1
    }
    const line = `TSOOTR_APP_KEY=${key}`
    const next = /^TSOOTR_APP_KEY=.*$/m.test(text)
      ? text.replace(/^TSOOTR_APP_KEY=.*$/m, line)
      : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`
    writeFileSync(path, next)
    this.success('TSOOTR_APP_KEY written to .env')
  }
}

/** `tsootr doctor [--json]`: manifest, config, layout and database checks (RFC 0009 §5). Exit 1 if one fails. */
export class DoctorCommand extends Command {
  static signature = 'doctor'
  static description = 'Check the manifest, config, layout and database'
  static boot = false

  async handle() {
    const report = await doctor(this.app)
    if (this.io.json) this.line(JSON.stringify(report))
    else {
      for (const c of report.checks) {
        const text = `${c.name}: ${c.message}`
        if (c.status === 'ok') this.success(text)
        else if (c.status === 'warn') this.warn(text)
        else this.error(text)
      }
    }
    return report.ok ? 0 : 1
  }
}

/**
 * `tsootr test [paths…]`: `bun test` with `TSOOTR_ENV=test`. The binary loads `.env.test` for this verb (its own
 * `DATABASE_URL`), and the test kit creates a throwaway database per test file from that URL.
 */
export class TestCommand extends Command {
  static signature = 'test'
  static description = 'Run the tests (TSOOTR_ENV=test)'
  static boot = false
  static args = {
    paths: arg.rest().describe('Test files or folders (default: all)'),
    filter: flag.string().optional().describe('Only tests whose name matches'),
  }

  async handle({ paths, filter }: Command.Args<typeof TestCommand>) {
    const proc = Bun.spawn([process.execPath, '--no-env-file', 'test', ...(filter ? ['-t', filter] : []), ...paths], {
      cwd: this.app.rootDir,
      env: { ...process.env, TSOOTR_ENV: 'test', NODE_ENV: 'test' },
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    return proc.exited
  }
}

export const builtinCommands: CommandClass[] = [
  ListCommand,
  AboutCommand,
  KeyGenerateCommand,
  DoctorCommand,
  TestCommand,
  DevCommand,
  ...makeCommands,
]
