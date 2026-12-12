import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Supervisor, setEnvValue, startSpecs } from '../src'

const BIN = join(import.meta.dir, '../src/bin.ts')
const root = mkdtempSync(join(tmpdir(), 'tsootr-start-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A process that prints, then runs until SIGTERM and says goodbye. */
const LONG = `trap 'echo bye; exit 0' TERM INT; echo "up as $TSOOTR_PROCESS on \${PORT:-none}"; while true; do sleep 0.05; done`

test('startSpecs: scale.min instances (at least one), one scheduler, shared port for several web instances', () => {
  const specs = startSpecs(
    {
      web: { command: 'tsootr serve', port: 3000, scale: { min: 2, max: 4 } },
      worker: { command: 'tsootr queue:work', scale: { min: 0, max: 3 } },
      scheduler: { command: 'tsootr schedule:run', scale: { min: 3 } },
    },
    { bin: '/kit/bin.ts' },
  )
  expect(specs.map((s) => s.name)).toEqual(['web#1', 'web#2', 'worker', 'scheduler'])
  expect(specs[0]?.argv.slice(-2)).toEqual(['serve', '--reuse-port'])
  expect(specs[0]?.env).toEqual({ TSOOTR_PROCESS: 'web', PORT: '3000' })
  // not watched, no dev assets: this is production
  expect(specs[0]?.argv).not.toContain('--watch')
  expect(specs[2]?.argv.at(-1)).toBe('queue:work')
})

test("startSpecs: the platform's PORT replaces the manifest's, only for processes that serve", () => {
  const specs = startSpecs(
    { web: { command: 'tsootr serve', port: 3000 }, worker: { command: 'tsootr queue:work' } },
    { platformPort: '8080' },
  )
  expect(specs[0]?.env?.PORT).toBe('8080')
  expect(specs[1]?.env?.PORT).toBeUndefined()
})

test('Supervisor: prefix false leaves the lines as they are (JSON logs stay JSON)', async () => {
  const lines: string[] = []
  const supervisor = new Supervisor([{ name: 'web', argv: ['sh', '-c', LONG], env: { TSOOTR_PROCESS: 'web' } }], {
    cwd: root,
    out: (l) => lines.push(l),
    log: () => {},
    prefix: false,
    shutdownTimeout: 5,
  }).start()
  for (let i = 0; i < 100 && !lines.includes('up as web on none'); i++) await Bun.sleep(20)
  expect(await supervisor.stop()).toBe(0)
  expect(lines).toEqual(['up as web on none', 'bye'])
})

test("tsootr start: every process of tsootr.toml, the platform's PORT, no prefix off a terminal, SIGTERM drains", async () => {
  writeFileSync(join(root, 'long.sh'), LONG)
  writeFileSync(
    join(root, 'tsootr.toml'),
    `[app]\nname = "start-demo"\nkit = "ts"\n\n[processes.web]\ncommand = "sh long.sh"\nport = 3000\n\n[processes.worker]\ncommand = "sh long.sh"\n`,
  )
  const proc = Bun.spawn([process.execPath, '--no-env-file', BIN, 'start'], {
    cwd: root,
    env: { ...process.env, PORT: '8099', TSOOTR_ENV: '' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let out = ''
  const reader = proc.stdout.getReader()
  const decoder = new TextDecoder()
  while (!(out.includes('up as web on 8099') && out.includes('up as worker on'))) {
    const r = await reader.read()
    if (r.done) break
    out += decoder.decode(r.value)
  }
  proc.kill('SIGTERM')
  for (let r = await reader.read(); !r.done; r = await reader.read()) out += decoder.decode(r.value)
  expect(await proc.exited).toBe(0)
  expect(out).toContain('tsootr start  start-demo')
  expect(out).not.toContain('[web]')
  expect(out.match(/^bye$/gm)).toHaveLength(2)

  const unknown = Bun.spawnSync([process.execPath, '--no-env-file', BIN, 'start', '--only', 'mailer'], { cwd: root })
  expect(unknown.exitCode).toBe(2)
  expect(unknown.stderr.toString()).toContain('No process mailer in tsootr.toml (web, worker)')
})

test('setEnvValue: replaces the line, or appends it', () => {
  expect(setEnvValue('A=1\nB=2\n', 'B', '3')).toBe('A=1\nB=3\n')
  expect(setEnvValue('A=1', 'B', '$2')).toBe('A=1\nB=$2\n')
  expect(setEnvValue('', 'B', '2')).toBe('B=2\n')
})

test('tsootr dev:cert: asks mkcert for the hosts, writes TLS_CERT, TLS_KEY and TSOOTR_APP_URL to .env', () => {
  const app = mkdtempSync(join(tmpdir(), 'tsootr-cert-'))
  const bin = join(app, 'bin')
  mkdirSync(bin)
  // a fake mkcert: records its arguments, writes the two files `-cert-file` and `-key-file` name
  writeFileSync(
    join(bin, 'mkcert'),
    `#!/bin/sh\necho "$@" >> mkcert.log\nwhile [ $# -gt 0 ]; do case "$1" in -cert-file|-key-file) echo pem > "$2"; shift;; esac; shift; done\n`,
  )
  chmodSync(join(bin, 'mkcert'), 0o755)
  writeFileSync(join(app, 'tsootr.toml'), '[app]\nname = "cert-demo"\nkit = "ts"\n')
  writeFileSync(join(app, '.env'), 'TSOOTR_APP_URL=http://localhost:3000\nTSOOTR_APP_KEY=k\n')
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  try {
    const run = Bun.spawnSync([process.execPath, '--no-env-file', BIN, 'dev:cert', 'myapp.test,*.myapp.test'], {
      cwd: app,
      env,
    })
    expect(run.exitCode).toBe(0)
    const log = readFileSync(join(app, 'mkcert.log'), 'utf8').trim().split('\n')
    expect(log[0]).toBe('-install')
    expect(log[1]).toBe(
      '-cert-file storage/certs/dev.pem -key-file storage/certs/dev-key.pem myapp.test *.myapp.test localhost 127.0.0.1 ::1',
    )
    expect(existsSync(join(app, 'storage/certs/dev.pem'))).toBe(true)
    expect(readFileSync(join(app, '.env'), 'utf8')).toBe(
      'TSOOTR_APP_URL=https://myapp.test:3000\nTSOOTR_APP_KEY=k\nTLS_CERT=storage/certs/dev.pem\nTLS_KEY=storage/certs/dev-key.pem\n',
    )

    const tooWide = Bun.spawnSync([process.execPath, '--no-env-file', BIN, 'dev:cert', '*.test'], { cwd: app, env })
    expect(tooWide.exitCode).toBe(2)
    expect(tooWide.stderr.toString()).toContain('browsers reject a wildcard directly under a top-level domain')
  } finally {
    rmSync(app, { recursive: true, force: true })
  }
})
