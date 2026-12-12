import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { arg, COMMANDS, Command, type CommandClass, flag, fromModules } from '@tsootr/core'
import { doctor } from '../doctor'
import { DevCommand, StartCommand } from '../supervisor'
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

/** `.env` text with `NAME=value` replaced, or appended when the line is missing. */
export function setEnvValue(text: string, name: string, value: string): string {
  const line = new RegExp(`^${name}=.*$`, 'm')
  if (line.test(text)) return text.replace(line, () => `${name}=${value}`)
  return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${name}=${value}\n`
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
    writeFileSync(path, setEnvValue(text, 'TSOOTR_APP_KEY', key))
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

const MKCERT_HINT = [
  'mkcert is not installed. It creates a local certificate authority your browsers trust:',
  '  Debian/Ubuntu  sudo apt install mkcert libnss3-tools',
  '  Fedora         sudo dnf install mkcert nss-tools',
  '  macOS          brew install mkcert nss',
  '  Windows        choco install mkcert',
  'or a release from https://github.com/FiloSottile/mkcert/releases',
]

/**
 * `tsootr dev:cert myapp.test,*.myapp.test`: a certificate for local HTTPS from mkcert's local CA (trusted by the
 * system and the browsers once `mkcert -install` ran), in `storage/certs/`. `TLS_CERT`, `TLS_KEY` and
 * `TSOOTR_APP_URL` are written to `.env`, which `tsootr serve` (and so `dev` and `start`) reads. Development only.
 */
export class DevCertCommand extends Command {
  static signature = 'dev:cert'
  static description = 'Create a trusted certificate for local HTTPS (mkcert) and point .env at it'
  static boot = false
  static args = {
    hosts: arg.string().describe('Host names, comma-separated: myapp.test,*.myapp.test (localhost is always added)'),
    install: flag.boolean().default(true).describe('Run `mkcert -install` first (--no-install: the CA is installed)'),
    appUrl: flag
      .boolean()
      .default(true)
      .describe('Set TSOOTR_APP_URL to https://<first host> (--no-app-url: leave it)'),
  }

  async handle({ hosts, install, appUrl }: Command.Args<typeof DevCertCommand>) {
    const names = hosts
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
    const tooWide = names.find((h) => /^\*\.[^.]+$/.test(h))
    if (tooWide) {
      this.error(
        `${tooWide}: browsers reject a wildcard directly under a top-level domain. Name the hosts, or one level down: *.myapp${tooWide.slice(1)}`,
      )
      return 2
    }
    const mkcert = Bun.which('mkcert', { PATH: process.env.PATH ?? '' })
    if (!mkcert) {
      for (const line of MKCERT_HINT) this.line(line)
      return 1
    }
    const root = this.app.rootDir
    const run = async (args: string[]) =>
      await Bun.spawn([mkcert, ...args], { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] }).exited
    if (install && (await run(['-install'])) !== 0) {
      this.error('`mkcert -install` failed')
      return 1
    }
    const cert = 'storage/certs/dev.pem'
    const key = 'storage/certs/dev-key.pem'
    mkdirSync(join(root, 'storage/certs'), { recursive: true })
    const all = [...new Set([...names, 'localhost', '127.0.0.1', '::1'])]
    if ((await run(['-cert-file', cert, '-key-file', key, ...all])) !== 0) {
      this.error('mkcert could not create the certificate')
      return 1
    }

    const path = join(root, '.env')
    let env = setEnvValue(
      setEnvValue(existsSync(path) ? readFileSync(path, 'utf8') : '', 'TLS_CERT', cert),
      'TLS_KEY',
      key,
    )
    const host = names.find((h) => !h.includes('*'))
    let url: string | undefined
    if (appUrl && host) {
      const current = /^TSOOTR_APP_URL=(.*)$/m.exec(env)?.[1]?.trim()
      let port = ''
      try {
        port = current ? new URL(current).port : ''
      } catch {}
      url = `https://${host}${port ? `:${port}` : ''}`
      env = setEnvValue(env, 'TSOOTR_APP_URL', url)
    }
    writeFileSync(path, env)
    this.success(
      `Certificate for ${all.join(', ')} in storage/certs/ (keep it out of git); TLS_CERT, TLS_KEY${url ? ', TSOOTR_APP_URL' : ''} set in .env`,
    )
    this.line('')
    this.line('Next:')
    if (host && host !== 'localhost')
      this.line(`  - Resolve ${host} to this machine: "127.0.0.1 ${host}" in /etc/hosts (or your local DNS).`)
    this.line('  - Restart `tsootr dev` (or `tsootr serve`): it now listens over HTTPS.')
    this.line(`  - Open ${url ?? `https://${host ?? 'localhost'}:3000`}.`)
    return 0
  }
}

export const builtinCommands: CommandClass[] = [
  ListCommand,
  AboutCommand,
  KeyGenerateCommand,
  DoctorCommand,
  TestCommand,
  DevCommand,
  StartCommand,
  DevCertCommand,
  ...makeCommands,
]
