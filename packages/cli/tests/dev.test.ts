import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processSpec, Supervisor } from '../src'

const BIN = join(import.meta.dir, '../src/bin.ts')
const root = mkdtempSync(join(tmpdir(), 'tsootr-dev-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A process that prints, then runs until SIGTERM and says goodbye. */
const LONG = `trap 'echo bye; exit 0' TERM INT; echo "up as $TSOOTR_PROCESS on \${PORT:-none}"; while true; do sleep 0.05; done`

test('processSpec: tsootr verbs run this kit under Bun (watched in dev); other commands through the shell', () => {
  expect(processSpec('web', { command: 'tsootr serve', port: 3000 }, { watch: true, bin: '/kit/bin.ts' })).toEqual({
    name: 'web',
    env: { TSOOTR_PROCESS: 'web', PORT: '3000', TSOOTR_DEV: '1' },
    argv: [process.execPath, '--no-env-file', '--watch', '--no-clear-screen', '/kit/bin.ts', 'serve'],
  })
  // TSOOTR_DEV (@tsootr/vue's asset build and live reload) only under dev, and only for the processes serving HTTP
  expect(processSpec('web', { command: 'tsootr serve', port: 3000 }, { bin: '/kit/bin.ts' }).env).toEqual({
    TSOOTR_PROCESS: 'web',
    PORT: '3000',
  })
  expect(processSpec('worker', { command: 'tsootr queue:work' }, { watch: true }).env).toEqual({
    TSOOTR_PROCESS: 'worker',
  })
  expect(
    processSpec('worker', { command: 'tsootr queue:work --queue=a,b' }, { bin: '/kit/bin.ts' }).argv.slice(-2),
  ).toEqual(['queue:work', '--queue=a,b'])
  expect(processSpec('docs', { command: 'python -m http.server' }).argv).toEqual([
    'sh',
    '-c',
    'exec python -m http.server',
  ])
})

test('Supervisor: output prefixed by process; a crash restarts it; stop drains every child', async () => {
  const lines: string[] = []
  const log: string[] = []
  const supervisor = new Supervisor(
    [
      { name: 'web', argv: ['sh', '-c', LONG], env: { TSOOTR_PROCESS: 'web', PORT: '3001' } },
      { name: 'flaky', argv: ['sh', '-c', 'echo boom; exit 3'] },
    ],
    { cwd: root, out: (l) => lines.push(l), log: (l) => log.push(l), shutdownTimeout: 5 },
  ).start()
  for (
    let i = 0;
    i < 100 && !(lines.includes('[web] up as web on 3001') && log.some((l) => l.includes('restarting')));
    i++
  )
    await Bun.sleep(20)
  expect(lines).toContain('[web] up as web on 3001')
  expect(lines).toContain('[flaky] boom')
  expect(log.some((l) => l.includes('flaky exited (3); restarting in 1s'))).toBe(true)
  expect(await supervisor.stop()).toBe(0)
  expect(lines).toContain('[web] bye')
})

test('tsootr dev: runs the processes of tsootr.toml; --only picks some; SIGINT stops them all', async () => {
  writeFileSync(join(root, 'long.sh'), LONG)
  writeFileSync(
    join(root, 'tsootr.toml'),
    `[app]\nname = "dev-demo"\nkit = "ts"\n\n[processes.web]\ncommand = "sh long.sh"\nport = 3002\n\n[processes.worker]\ncommand = "sh -c 'echo worker-up; sleep 30'"\n`,
  )
  const proc = Bun.spawn([process.execPath, '--no-env-file', BIN, 'dev', '--only', 'web'], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let out = ''
  const reader = proc.stdout.getReader()
  const decoder = new TextDecoder()
  while (!out.includes('[web] up as web on 3002')) {
    const r = await reader.read()
    if (r.done) break
    out += decoder.decode(r.value)
  }
  proc.kill('SIGINT')
  for (let r = await reader.read(); !r.done; r = await reader.read()) out += decoder.decode(r.value)
  const exitCode = await proc.exited
  expect(exitCode).toBe(0)
  expect(out).toContain('tsootr dev  dev-demo')
  expect(out).toContain('[web] bye')
  expect(out).not.toContain('worker-up')

  const unknown = Bun.spawnSync([process.execPath, '--no-env-file', BIN, 'dev', '--only', 'mailer'], { cwd: root })
  expect(unknown.exitCode).toBe(2)
  expect(unknown.stderr.toString()).toContain('No process mailer in tsootr.toml (web, worker)')
})
