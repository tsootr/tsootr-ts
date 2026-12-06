import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { SQL } from 'bun'
import { DEV_PACKAGES, names, PACKAGES, packageJson, scaffold } from '../src'

const PACKAGES_DIR = join(import.meta.dir, '../..')
const CLI = join(PACKAGES_DIR, 'cli/src/bin.ts')
const TSC = join(PACKAGES_DIR, '../node_modules/.bin/tsc')
const DATABASE_URL = process.env.DATABASE_URL

// inside the workspace, so the new app's `@tsootr/*` can point at these packages
const tmp = join(import.meta.dir, `.tmp-${process.pid}`)
const app = join(tmp, 'My Shop')
afterAll(() => process.env.KEEP_TMP || rmSync(tmp, { recursive: true, force: true }))

describe('names() and packageJson()', () => {
  test('the folder names the app (RFC 0004), its title and its database', () => {
    expect(names('/x/My Shop')).toEqual({ name: 'my-shop', title: 'My Shop', db: 'my_shop' })
    expect(() => names('/x/1shop')).toThrow(/cannot name an app/)
  })

  test('every @tsootr/* package at one exact version', () => {
    const pkg = packageJson('my-shop', '0.1.0')
    expect(pkg.dependencies['@tsootr/http']).toBe('0.1.0')
    expect((pkg.devDependencies as Record<string, string>)['@tsootr/testing']).toBe('0.1.0')
    expect(pkg.scripts.dev).toBe('tsootr dev')
  })
})

describe('scaffold()', () => {
  let files: string[] = []
  beforeAll(async () => {
    files = await scaffold({ dir: app, version: '0.1.0' })
    // what `bun install` would do, with this workspace's packages
    mkdirSync(join(app, 'node_modules/@tsootr'), { recursive: true })
    for (const p of [...PACKAGES, ...DEV_PACKAGES])
      symlinkSync(join(PACKAGES_DIR, p), join(app, 'node_modules/@tsootr', p))
  })

  test('files: dot files renamed, .tpl dropped, placeholders filled, a fresh key in .env', () => {
    expect(files).toEqual(
      expect.arrayContaining(['.env', '.env.example', '.env.test', '.gitignore', 'main.ts', 'tsootr.toml']),
    )
    expect(files).toContain('modules/todos/tests/api.test.ts')
    expect(files.some((f) => f.includes('{{') || f.endsWith('.tpl'))).toBe(false)
    const toml = readFileSync(join(app, 'tsootr.toml'), 'utf8')
    expect(toml).toContain('name = "my-shop"')
    expect(readFileSync(join(app, '.env.test'), 'utf8')).toContain('/my_shop_test')
    expect(readFileSync(join(app, '.env'), 'utf8')).toMatch(/^TSOOTR_APP_KEY=[A-Za-z0-9+/]{43}=$/m)
    for (const f of files) expect(readFileSync(join(app, f), 'utf8'), f).not.toMatch(/\{\{\w+\}\}/)
  })

  test('a folder that is not empty is refused', async () => {
    await expect(scaffold({ dir: app })).rejects.toThrow(/not empty/)
  })

  test('the app type-checks', async () => {
    const proc = Bun.spawn([TSC, '--noEmit', '-p', app], { stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(proc.stdout).text()
    expect(await proc.exited, out).toBe(0)
  }, 120_000)
})

describe.skipIf(!DATABASE_URL)('the new app runs', () => {
  const db = `tsootr_create_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  // the process environment wins over the app's .env files (RFC 0003), so the throwaway database is used
  const env: Record<string, string | undefined> = {
    ...process.env,
    DATABASE_URL: Object.assign(new URL(base), { pathname: `/${db}` }).toString(),
    TSOOTR_ENV: undefined,
  }

  const tsootr = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, '--no-env-file', CLI, ...args], {
      cwd: app,
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code: await proc.exited, out, err }
  }

  beforeAll(async () => {
    await admin.unsafe(`create database "${db}"`)
  })
  afterAll(async () => {
    await admin.unsafe(`drop database if exists "${db}" with (force)`)
    await admin.close()
  })

  test('doctor: manifest, layout and database checked; the todos module and its roles found', async () => {
    const { code, out } = await tsootr('doctor', '--json')
    const report = JSON.parse(out)
    expect(code, out).toBe(0)
    expect(report).toMatchObject({ ok: true, kit: 'ts', app: { name: 'my-shop' } })
    expect(report.checks.find((c: { name: string }) => c.name === 'migrations').status).toBe('warn') // none applied yet
    expect(report.modules).toEqual([
      expect.objectContaining({
        name: 'todos',
        listed: true,
        roles: expect.arrayContaining(['routes', 'jobs', 'migrations']),
      }),
    ])
    expect(report.processes.map((p: { name: string }) => p.name)).toEqual(['web', 'worker', 'scheduler'])
  }, 60_000)

  test('its own tests pass (they migrate the database first); then db:migrate and db:seed', async () => {
    const tests = await tsootr('test')
    expect(tests.code, tests.out + tests.err).toBe(0)
    expect(tests.err).toMatch(/\b6 pass\b/)
    expect(await tsootr('db:migrate')).toMatchObject({ code: 0 })
    expect(await tsootr('db:seed')).toMatchObject({ code: 0 })
  }, 120_000)

  test('serve answers /_health and the todos API, then stops cleanly on SIGTERM', async () => {
    // PORT=0: the OS picks a free port (a random one could already be in use), read back from `http.listening`
    const proc = Bun.spawn([process.execPath, '--no-env-file', CLI, 'serve'], {
      cwd: app,
      env: { ...env, PORT: '0', LOG_FORMAT: 'json' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    let said = ''
    const stderr = new Response(proc.stderr).text()
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let base: string | undefined
    while (!base) {
      const chunk = await reader.read()
      if (chunk.done) break
      said += decoder.decode(chunk.value)
      base = /"msg":"http\.listening".*?"url":"(http:\/\/[^"]+?)\/?"/.exec(said)?.[1]
    }
    const reading = (async () => {
      for (let c = await reader.read(); !c.done; c = await reader.read()) said += decoder.decode(c.value)
    })()

    const health = base ? (await fetch(`${base}/_health`)).status : 0
    const created = base
      ? await fetch(`${base}/todos`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'From curl' }),
        })
      : undefined
    const list = base ? ((await (await fetch(`${base}/todos`)).json()) as { data: { title: string }[] }) : undefined
    proc.kill('SIGTERM')
    const code = await proc.exited
    await reading
    said += await stderr

    expect(health, said).toBe(200)
    expect(created?.status, said).toBe(201)
    expect(
      list?.data.map((t) => t.title),
      said,
    ).toContain('From curl')
    expect(code, said).toBe(0) // RFC 0001 §5: a graceful shutdown exits 0
  }, 60_000)
})
