import {
  type Application,
  COMMANDS,
  type CommandClass,
  ConsoleIO,
  EnvError,
  fromModules,
  parseArgs,
  TsootrError,
  UsageError,
} from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { builtinCommands } from './commands/builtin'
import { commandHelp } from './io'

/** RFC 0009 §4 exit codes. */
export const EXIT = { ok: 0, failure: 1, usage: 2, config: 3, migrations: 4, interrupted: 130 } as const

/**
 * Runs `tsootr <verb> [args]`: the built-in verbs, those the providers contribute (`this.commands([...])`), and the
 * modules' own (`defineModule({ commands })`). Nothing is discovered from files. Returns the exit code.
 */
export class CliKernel {
  /** True after a long-running command started (`serve`, `queue:work`, `dev`): the process stays alive. */
  keepAlive = false

  constructor(readonly app: Application) {
    app.instance(CliKernel, this)
  }

  private get io(): ConsoleIO {
    return this.app.resolve(ConsoleIO)
  }

  /** Every command by signature; a module's command can replace a built-in one. */
  commands(): Map<string, CommandClass> {
    this.app.registerProviders()
    const all = [
      ...builtinCommands,
      ...(this.app.taggedTokens(COMMANDS) as CommandClass[]),
      ...fromModules(this.app.modules, 'commands'),
    ]
    return new Map(all.map((c) => [c.signature, c]))
  }

  async run(argv: readonly string[]): Promise<number> {
    try {
      return await this.dispatch(argv)
    } catch (error) {
      if (error instanceof UsageError) {
        this.io.error(`✗ ${error.message}\n`)
        return EXIT.usage
      }
      if (error instanceof EnvError) {
        this.io.error(`${error.message}\n`) // already starts with "✖ Invalid environment"
        return EXIT.config
      }
      const message =
        error instanceof TsootrError
          ? error.message
          : error instanceof Error
            ? (error.stack ?? error.message)
            : String(error)
      this.io.error(`✗ ${message}\n`)
      return EXIT.failure
    }
  }

  private async dispatch(input: readonly string[]): Promise<number> {
    const argv = withoutEnvFlag(input)
    const [first, ...rest] = argv
    if (first === undefined || first === '--help' || first === '-h') return this.dispatch(['list', ...rest])
    if (first === '--version' || first === '-v') return this.dispatch(['about', ...rest])
    const commands = this.commands()
    const cmd = commands.get(first)
    if (!cmd) {
      const close = [...commands.keys()].filter(
        (k) => k.startsWith(`${first.split(':')[0]}:`) || distance(k, first) <= 2,
      )
      throw new UsageError(
        `Unknown command "${first}".${close.length ? ` Did you mean: ${close.slice(0, 5).join(', ')}?` : ''} Run \`tsootr list\`.`,
      )
    }
    if (rest.includes('--help') || rest.includes('-h')) {
      this.io.write(`${commandHelp(cmd)}\n`)
      return EXIT.ok
    }
    // --json is global (RFC 0009 §4); a command that declares its own `json` flag receives it as usual
    const own = cmd.args && 'json' in cmd.args
    if (!own && rest.includes('--json')) this.io.json = true
    let args: Record<string, unknown>
    try {
      args = parseArgs(cmd.args ?? {}, own ? rest : rest.filter((a) => a !== '--json'))
    } catch (e) {
      if (!(e instanceof UsageError)) throw e
      this.io.error(`✗ ${e.message}\n\n${commandHelp(cmd)}\n`)
      return EXIT.usage
    }
    if (cmd.boot !== false) await this.app.start({ signals: !!cmd.longRunning })
    const scope = this.app.createScope()
    try {
      const code = await runInContext({ app: this.app, scope, requestId: `cli:${cmd.signature}` }, async () => {
        const instance = scope.build(cmd as never) as { handle?: (args: unknown) => unknown }
        if (typeof instance.handle !== 'function')
          throw new TsootrError('cli.no_handle', `${cmd.name} has no handle(args) method`)
        return instance.handle(args)
      })
      if (cmd.longRunning && (typeof code !== 'number' || code === 0)) this.keepAlive = true
      return typeof code === 'number' ? code : EXIT.ok
    } finally {
      if (!cmd.longRunning) {
        await scope.dispose()
        await this.app.shutdown()
      }
    }
  }
}

/** `--env=x` / `--env x` are read by the binary before the app is built (RFC 0009 §4); commands never see them. */
export function envFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a.startsWith('--env=')) return a.slice(6)
    if (a === '--env') return argv[i + 1]
  }
  return undefined
}

function withoutEnvFlag(argv: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === '--env') i++
    else if (!a.startsWith('--env=')) out.push(a)
  }
  return out
}

/** Levenshtein distance, for "did you mean". */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++)
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    prev = row
  }
  return prev[b.length] as number
}
