import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { SQL } from 'bun'
import { DEV_PACKAGES, names, PACKAGES, packageJson, STARTERS, type Starter, scaffold } from '../src'

const PACKAGES_DIR = join(import.meta.dir, '../..')
const CLI = join(PACKAGES_DIR, 'cli/src/bin.ts')
const TSC = join(PACKAGES_DIR, '../node_modules/.bin/tsc')
const DATABASE_URL = process.env.DATABASE_URL

// inside the workspace, so the new app's `@tsootr/*` can point at these packages
const tmp = join(import.meta.dir, `.tmp-${process.pid}`)
afterAll(() => process.env.KEEP_TMP || rmSync(tmp, { recursive: true, force: true }))

/** What each starter must have: its modules, how many tests it ships, and text its home page shows once seeded. */
const EXPECT: Record<Starter, { modules: string[]; tests: number; home: string }> = {
  default: { modules: ['todos'], tests: 8, home: 'Pay the electricity bill' },
  shop: { modules: ['catalog', 'orders'], tests: 6, home: 'Sisal basket' },
  booking: { modules: ['bookings'], tests: 6, home: 'Braids' },
  invoicing: { modules: ['accounts', 'customers', 'invoices'], tests: 9, home: 'Sign in' },
}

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
  test('an unknown starter is refused', async () => {
    await expect(scaffold({ dir: join(tmp, 'x'), template: 'blog' as Starter })).rejects.toThrow(/No starter "blog"/)
  })

  test('a folder that is not empty is refused', async () => {
    mkdirSync(join(tmp, 'full'), { recursive: true })
    await Bun.write(join(tmp, 'full/x'), 'x')
    await expect(scaffold({ dir: join(tmp, 'full') })).rejects.toThrow(/not empty/)
  })
})

describe.each([...STARTERS])('the %s starter', (starter) => {
  const app = join(tmp, starter, 'My Shop')
  const expected = EXPECT[starter]
  let files: string[] = []
  let refused: { code: number; said: string } | undefined
  let made = { code: -1, said: '' }
  /** `tsootr make:validator <first module> Register`, with the app's own .env. */
  const makeValidator = async () => {
    const proc = Bun.spawn(
      [process.execPath, '--no-env-file', CLI, 'make:validator', expected.modules[0] as string, 'Register'],
      {
        cwd: app,
        env: { ...process.env, TSOOTR_ENV: undefined, DATABASE_URL: undefined },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const said = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text())
    return { code: await proc.exited, said }
  }
  beforeAll(async () => {
    files = await scaffold({ dir: app, version: '0.1.0', template: starter })
    // what `bun install` would do, with this workspace's packages
    mkdirSync(join(app, 'node_modules/@tsootr'), { recursive: true })
    for (const p of [...PACKAGES, ...DEV_PACKAGES, 'auth'])
      symlinkSync(join(PACKAGES_DIR, p), join(app, 'node_modules/@tsootr', p))
    symlinkSync(realpathSync(join(PACKAGES_DIR, 'vue/node_modules/vue')), join(app, 'node_modules/vue'))
    // a generated validator class, so the type-check below covers the stub too
    const module = `modules/${expected.modules[0]}`
    if (existsSync(join(app, `${module}/schemas.ts`))) {
      // RFC 0002 rule 1: schemas.ts and schemas/ cannot both exist; the generator says how to move the file
      refused = await makeValidator()
      mkdirSync(join(app, `${module}/schemas`))
      renameSync(join(app, `${module}/schemas.ts`), join(app, `${module}/schemas/index.ts`))
      files = files.map((f) => (f === `${module}/schemas.ts` ? `${module}/schemas/index.ts` : f))
    }
    made = await makeValidator()
  })

  test("make:validator writes a Validator class in the module's schemas/, never beside a schemas.ts", () => {
    const module = `modules/${expected.modules[0]}`
    if (refused) {
      expect(refused.code).toBe(1)
      expect(refused.said).toContain(`Move ${module}/schemas.ts to ${module}/schemas/index.ts`)
    }
    expect(made.code, made.said).toBe(0)
    const file = readFileSync(join(app, `${module}/schemas/register-validator.ts`), 'utf8')
    expect(file).toContain('export class RegisterValidator extends Validator')
    expect(file).toContain('export type RegisterInput')
  })

  test('files: the base and the starter, dot files renamed, .tpl dropped, placeholders filled, a fresh key', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        '.env',
        '.env.example',
        '.env.test',
        '.gitignore',
        'bunfig.toml',
        'main.ts',
        'tsootr.toml',
      ]),
    )
    expect(files).toEqual(expect.arrayContaining(['config/app.ts', 'ui/client.ts', 'README.md', 'modules/index.ts']))
    for (const m of expected.modules)
      expect(
        files.some((f) => f.startsWith(`modules/${m}/`)),
        m,
      ).toBe(true)
    expect(files.some((f) => f.includes('{{') || f.endsWith('.tpl'))).toBe(false)
    const toml = readFileSync(join(app, 'tsootr.toml'), 'utf8')
    expect(toml).toContain('name = "my-shop"')
    expect(readFileSync(join(app, '.env.test'), 'utf8')).toContain('/my_shop_test')
    expect(readFileSync(join(app, '.env'), 'utf8')).toMatch(/^TSOOTR_APP_KEY=[A-Za-z0-9+/]{43}=$/m)
    for (const f of files) expect(readFileSync(join(app, f), 'utf8'), f).not.toMatch(/\{\{\w+\}\}/)
  })

  test('config/index.ts lists every config file (RFC 0003 §4: listed, never discovered)', () => {
    const index = readFileSync(join(app, 'config/index.ts'), 'utf8')
    const namespaces = files
      .filter((f) => /^config\/[a-z-]+\.ts$/.test(f) && !['config/env.ts', 'config/index.ts'].includes(f))
      .map((f) => f.slice('config/'.length, -'.ts'.length))
    expect(namespaces).toContain('app')
    for (const name of namespaces) {
      expect(index, name).toContain(`from './${name}'`)
      expect(index, name).toContain(`${name}: ${name}(env)`)
    }
  })

  test('the app type-checks', async () => {
    const proc = Bun.spawn([TSC, '--noEmit', '-p', app], { stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(proc.stdout).text()
    expect(await proc.exited, out).toBe(0)
  }, 120_000)

  describe.skipIf(!DATABASE_URL)('runs', () => {
    const db = `tsootr_create_${process.pid}_${starter}_${Math.random().toString(36).slice(2, 8)}`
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

    test('doctor: manifest, layout and database checked; the modules and their roles found', async () => {
      const { code, out } = await tsootr('doctor', '--json')
      const report = JSON.parse(out)
      expect(code, out).toBe(0)
      expect(report).toMatchObject({ ok: true, kit: 'ts', app: { name: 'my-shop' } })
      expect(report.checks.find((c: { name: string }) => c.name === 'migrations').status).toBe('warn') // none applied yet
      expect(report.modules.map((m: { name: string; listed: boolean }) => [m.name, m.listed])).toEqual(
        expected.modules.map((m) => [m, true]),
      )
      for (const m of report.modules) expect(m.roles, m.name).toEqual(expect.arrayContaining(['routes', 'migrations']))
      expect(report.processes.map((p: { name: string }) => p.name)).toEqual(['web', 'worker', 'scheduler'])
    }, 60_000)

    test('its own tests pass (they migrate the database first); then db:migrate and db:seed', async () => {
      const tests = await tsootr('test')
      expect(tests.code, tests.out + tests.err).toBe(0)
      expect(tests.err).toMatch(new RegExp(`\\b${expected.tests} pass\\b`))
      expect(await tsootr('db:migrate')).toMatchObject({ code: 0 })
      const seed = await tsootr('db:seed')
      expect(seed.code, seed.out + seed.err).toBe(0)
    }, 120_000)

    test('serve answers /_health and shows the seeded home page, then stops cleanly on SIGTERM', async () => {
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
      let url: string | undefined
      while (!url) {
        const chunk = await reader.read()
        if (chunk.done) break
        said += decoder.decode(chunk.value)
        url = /"msg":"http\.listening".*?"url":"(http:\/\/[^"]+?)\/?"/.exec(said)?.[1]
      }
      const reading = (async () => {
        for (let c = await reader.read(); !c.done; c = await reader.read()) said += decoder.decode(c.value)
      })()

      const health = url ? (await fetch(`${url}/_health`)).status : 0
      const home = url ? await fetch(url, { headers: { accept: 'text/html' } }) : undefined
      const page = (await home?.text()) ?? ''
      proc.kill('SIGTERM')
      const code = await proc.exited
      await reading
      said += await stderr

      expect(health, said).toBe(200)
      expect(home?.status, said).toBe(200)
      expect(page, said).toContain(expected.home)
      expect(code, said).toBe(0) // RFC 0001 §5: a graceful shutdown exits 0
    }, 60_000)
  })
})
