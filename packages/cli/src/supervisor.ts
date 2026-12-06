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
 */
export function processSpec(
  name: string,
  entry: ProcessEntry,
  options: { watch?: boolean; bin?: string } = {},
): ProcessSpec {
  const words = entry.command.trim().split(/\s+/)
  const env: Record<string, string> = {
    TSOOTR_PROCESS: name,
    ...(entry.port ? { PORT: String(entry.port) } : {}),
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
    const out = this.options.out ?? ((l: string) => process.stdout.write(`${l}\n`))
    const decoder = new TextDecoder()
    let buffer = ''
    const reader = stream.getReader()
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) out(`[${name}] ${line}`)
    }
    if (buffer) out(`[${name}] ${buffer}`)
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
    this.app // bind now: the supervisor's callbacks and the signal handler run outside this unit of work
    const read = readManifest(this.app.rootDir)
    if (!read) {
      this.error('No tsootr.toml: `tsootr dev` runs its [processes.*] (RFC 0004)')
      return 3
    }
    const errors = read.problems.filter((p) => p.level === 'error')
    if (errors.length) {
      for (const p of errors) this.error(`tsootr.toml: ${p.message}`)
      return 3
    }
    const entries = Object.entries(read.manifest.processes).filter(([name]) => !only.length || only.includes(name))
    const unknown = only.filter((n) => !(n in read.manifest.processes))
    if (unknown.length) {
      this.error(`No process ${unknown.join(', ')} in tsootr.toml (${Object.keys(read.manifest.processes).join(', ')})`)
      return 2
    }
    const supervisor = new Supervisor(
      entries.map(([name, entry]) => processSpec(name, entry, { watch: true })),
      { cwd: this.app.rootDir, env: { TSOOTR_ENV: process.env.TSOOTR_ENV || 'development' }, log: (l) => this.line(l) },
    ).start()
    this.line(`  tsootr dev  ${read.manifest.app.name}  (supervisor pid ${process.pid})`)
    const onSignal = (signal: NodeJS.Signals) => {
      this.line(`  ${signal}: stopping ${entries.length} process(es)…`)
      void supervisor.stop(signal).then((code) => process.exit(code))
    }
    process.once('SIGTERM', onSignal)
    process.once('SIGINT', onSignal)
    return 0
  }
}
