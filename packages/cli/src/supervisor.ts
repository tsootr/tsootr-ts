import { join } from 'node:path'
import { Command, flag } from '@tsootr/core'
import { type ProcessEntry, readManifest } from './manifest'

/** One child process: its name (from `tsootr.toml`), what it runs, and its extra environment. */
export type ProcessSpec = { name: string; argv: string[]; env?: Record<string, string> }

const BIN = join(import.meta.dir, 'bin.ts')

/**
 * What to spawn for a `[processes.<name>]` entry: a `tsootr <verb>` command runs this kit's binary under Bun (with
 * `--watch` in development); anything else runs through the shell (RFC 0004 rule 2). With `watch`, a process that
 * has a `port` (it serves HTTP) also gets `TSOOTR_DEV=1`: @tsootr/vue then builds the assets and serves live reload.
 * `platformPort` (the platform's `PORT`, under `tsootr start`) replaces the manifest's port.
 */
export function processSpec(
  name: string,
  entry: ProcessEntry,
  options: { watch?: boolean; bin?: string; platformPort?: string } = {},
): ProcessSpec {
  const words = entry.command.trim().split(/\s+/)
  // the platform's PORT (where it routes traffic) wins over the manifest's under `tsootr start`
  const port = entry.port ? (options.platformPort ?? String(entry.port)) : undefined
  const env: Record<string, string> = {
    TSOOTR_PROCESS: name,
    ...(port ? { PORT: port } : {}),
    ...(entry.port && options.watch ? { TSOOTR_DEV: '1' } : {}),
  }
  if (words[0] === 'tsootr')
    return {
      name,
      env,
      argv: [
        process.execPath,
        '--no-env-file',
        ...(options.watch ? ['--watch', '--no-clear-screen'] : []),
        options.bin ?? BIN,
        ...words.slice(1),
      ],
    }
  // exec: the shell becomes the command, so the signals the supervisor sends reach it (and nothing is orphaned)
  return { name, env, argv: ['sh', '-c', `exec ${entry.command}`] }
}

type Child = { spec: ProcessSpec; proc?: Bun.Subprocess; startedAt: number; restarts: number; exited?: number | null }

/**
 * Runs each process as a child, prefixes its output with its name, restarts a crashed one with backoff (1 s,
 * 2 s, 4 s … 30 s; reset after a minute up), forwards SIGTERM/SIGINT, waits for the children to drain (then kills
 * what is left), and resolves with the exit code.
 */
export class Supervisor {
  private readonly children: Child[]
  private stopping = false
  private done!: (code: number) => void
  readonly finished = new Promise<number>((resolve) => {
    this.done = resolve
  })

  constructor(
    specs: ProcessSpec[],
    private readonly options: {
      cwd: string
      env?: Record<string, string>
      /** Seconds a child gets after SIGTERM (default `TSOOTR_SHUTDOWN_GRACE` + 5, RFC 0001 §5). */
      shutdownTimeout?: number
      log?: (line: string) => void
      out?: (line: string) => void
      /** Prefix each line with `[name]` (default true). Off for `tsootr start` off a terminal: logs stay JSON lines. */
      prefix?: boolean
    },
  ) {
    this.children = specs.map((spec) => ({ spec, startedAt: 0, restarts: 0 }))
  }

  private log(line: string) {
    ;(this.options.log ?? ((l: string) => process.stdout.write(`${l}\n`)))(line)
  }

  start(): this {
    for (const c of this.children) this.spawn(c)
    return this
  }

  get pids(): Record<string, number | undefined> {
    return Object.fromEntries(this.children.map((c) => [c.spec.name, c.proc?.pid]))
  }

  private spawn(child: Child): void {
    child.startedAt = Date.now()
    child.exited = undefined
    const proc = Bun.spawn(child.spec.argv, {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env, ...child.spec.env },
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
    })
    child.proc = proc
    void this.pipe(proc.stdout, child.spec.name)
    void this.pipe(proc.stderr, child.spec.name)
    this.log(`  ➜ ${child.spec.name.padEnd(10)} pid ${proc.pid}`)
    void proc.exited.then((code) => this.onExit(child, proc, code))
  }

  private async pipe(stream: ReadableStream<Uint8Array>, name: string): Promise<void> {
    const write = this.options.out ?? ((l: string) => process.stdout.write(`${l}\n`))
    const out = this.options.prefix === false ? write : (line: string) => write(`[${name}] ${line}`)
    const decoder = new TextDecoder()
    let buffer = ''
    const reader = stream.getReader()
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) out(line)
    }
    if (buffer) out(buffer)
  }

  private onExit(child: Child, proc: Bun.Subprocess, code: number | null): void {
    if (child.proc !== proc) return
    child.exited = code
    if (this.stopping) {
      if (this.children.every((c) => c.exited !== undefined))
        this.done(this.children.every((c) => c.exited === 0 || c.exited === 130) ? 0 : 1)
      return
    }
    if (Date.now() - child.startedAt > 60_000) child.restarts = 0
    const delay = Math.min(30_000, 1000 * 2 ** child.restarts++)
    this.log(`  ✗ ${child.spec.name} exited (${code ?? 'signal'}); restarting in ${delay / 1000}s`)
    setTimeout(() => {
      if (!this.stopping) this.spawn(child)
    }, delay)
  }

  /** Forward the signal to every child; kill the ones still running after the timeout. */
  async stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<number> {
    if (this.stopping) return this.finished
    this.stopping = true
    const running = this.children.filter((c) => c.proc && c.exited === undefined)
    for (const c of this.children) if (!running.includes(c)) c.exited = 0 // waiting to restart: nothing to stop
    if (!running.length) this.done(0)
    for (const c of running) c.proc?.kill(signal)
    const grace = this.options.shutdownTimeout ?? Number(process.env.TSOOTR_SHUTDOWN_GRACE ?? 25) + 5
    const timer = setTimeout(() => {
      for (const c of running) if (c.exited === undefined) c.proc?.kill('SIGKILL')
    }, grace * 1000)
    const code = await this.finished
    clearTimeout(timer)
    return code
  }
}

/**
 * What `tsootr start` runs: `scale.min` instances of each process (at least one; the scheduler exactly one, RFC 0004
 * rule 4), named `web#1`, `web#2` when there are several. Several `tsootr serve` instances share the port
 * (`--reuse-port`). The platform's `PORT`, when set, replaces the manifest's port.
 */
export function startSpecs(
  processes: Record<string, ProcessEntry>,
  options: { platformPort?: string; bin?: string } = {},
): ProcessSpec[] {
  const specs: ProcessSpec[] = []
  for (const [name, entry] of Object.entries(processes)) {
    const scheduler = /^tsootr\s+schedule:run\b/.test(entry.command.trim())
    const instances = scheduler ? 1 : Math.max(1, entry.scale?.min ?? 1)
    for (let i = 1; i <= instances; i++) {
      const spec = processSpec(name, entry, options)
      if (instances > 1) {
        spec.name = `${name}#${i}`
        if (/^tsootr\s+serve\b/.test(entry.command.trim()) && spec.argv[0] === process.execPath)
          spec.argv.push('--reuse-port')
      }
      specs.push(spec)
    }
  }
  return specs
}

/** `tsootr dev` and `tsootr start`: read `tsootr.toml`, pick `--only` processes, supervise them until a signal. */
function superviseManifest(
  cmd: Command,
  only: string[],
  mode: {
    verb: 'dev' | 'start'
    specs: (processes: Record<string, ProcessEntry>) => ProcessSpec[]
    env: Record<string, string>
    prefix: boolean
  },
): number {
  cmd.app // bind now: the supervisor's callbacks and the signal handler run outside this unit of work
  const read = readManifest(cmd.app.rootDir)
  if (!read) {
    cmd.error(`No tsootr.toml: \`tsootr ${mode.verb}\` runs its [processes.*] (RFC 0004)`)
    return 3
  }
  const errors = read.problems.filter((p) => p.level === 'error')
  if (errors.length) {
    for (const p of errors) cmd.error(`tsootr.toml: ${p.message}`)
    return 3
  }
  const unknown = only.filter((n) => !(n in read.manifest.processes))
  if (unknown.length) {
    cmd.error(`No process ${unknown.join(', ')} in tsootr.toml (${Object.keys(read.manifest.processes).join(', ')})`)
    return 2
  }
  const picked = Object.fromEntries(
    Object.entries(read.manifest.processes).filter(([name]) => !only.length || only.includes(name)),
  )
  const specs = mode.specs(picked)
  const supervisor = new Supervisor(specs, {
    cwd: cmd.app.rootDir,
    env: mode.env,
    log: (l) => cmd.line(l),
    prefix: mode.prefix,
  }).start()
  cmd.line(`  tsootr ${mode.verb}  ${read.manifest.app.name}  (supervisor pid ${process.pid})`)
  const onSignal = (signal: NodeJS.Signals) => {
    cmd.line(`  ${signal}: stopping ${specs.length} process(es)…`)
    void supervisor.stop(signal).then((code) => process.exit(code))
  }
  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)
  return 0
}

/**
 * `tsootr dev`: every process of `tsootr.toml` (one instance each), restarted by `bun --watch` when a file changes.
 * `--only web,worker` runs some of them.
 */
export class DevCommand extends Command {
  static signature = 'dev'
  static description = 'Run the processes of tsootr.toml, restarted when files change'
  static boot = false
  static longRunning = true
  static args = { only: flag.list().describe('Process names, e.g. web,worker') }

  handle({ only }: Command.Args<typeof DevCommand>) {
    return superviseManifest(this, only, {
      verb: 'dev',
      specs: (processes) => Object.entries(processes).map(([name, entry]) => processSpec(name, entry, { watch: true })),
      env: { TSOOTR_ENV: process.env.TSOOTR_ENV || 'development' },
      prefix: true,
    })
  }
}

/**
 * `tsootr start`: every process of `tsootr.toml` in one container, for hosts that run a single service: a supervisor
 * restarts a crashed process (backoff 1 s … 30 s), forwards SIGTERM and waits for the processes to drain. Off a
 * terminal, output is not prefixed, so JSON log lines stay JSON. `--only web,worker` runs some of them.
 */
export class StartCommand extends Command {
  static signature = 'start'
  static description = 'Run the processes of tsootr.toml under a supervisor (one-container hosts)'
  static boot = false
  static longRunning = true
  static args = { only: flag.list().describe('Process names, e.g. web,worker') }

  handle({ only }: Command.Args<typeof StartCommand>) {
    return superviseManifest(this, only, {
      verb: 'start',
      specs: (processes) => startSpecs(processes, { platformPort: process.env.PORT || undefined }),
      env: { TSOOTR_ENV: process.env.TSOOTR_ENV || 'production' },
      prefix: !!process.stdout.isTTY,
    })
  }
}
