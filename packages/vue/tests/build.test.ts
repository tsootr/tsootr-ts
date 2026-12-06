import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Application } from '@tsootr/core'
import { componentId, vuePackages } from '../src'
import { findIslands } from '../src/build-entry'
import { build, FIXTURE, vueApp } from './support'

const OUT = join(FIXTURE, 'public/build')

describe('the asset build (RFC 0012 §6)', () => {
  afterAll(() => rmSync(OUT, { recursive: true, force: true }))

  test('findIslands: every component used with hydrate, in modules/, ui/ and Vue packages', () => {
    const tests = realpathSync(import.meta.dir)
    expect(findIslands(FIXTURE).map((f) => relative(tests, realpathSync(f)))).toEqual([
      // imported by name from @acme/ui (its package.json maps Toggle) and used in the package's own views
      'fixture-packages/acme-ui/src/toggle.vue',
      'fixture/modules/trips/components/counter.vue',
      'fixture/modules/trips/components/day-card.vue',
      'fixture/modules/trips/components/map-widget.vue',
      'fixture/modules/trips/components/with-id.vue',
    ])
  })

  test('vuePackages: the dependencies that declare components, a runtime or views under "tsootr"', () => {
    const [acme, ...rest] = vuePackages(FIXTURE)
    expect(rest).toEqual([])
    expect(acme?.name).toBe('@acme/ui')
    expect(Object.keys(acme?.components ?? {})).toEqual(['Toggle', 'Menu'])
    expect(acme?.runtime).toEndWith('acme-ui/src/runtime.ts')
    expect(acme?.views).toEndWith('acme-ui/src/views')
  })

  test('ids (RFC 0012 §2): pkg:<package>/<path> for packages, <module>/<path> and ui/<path> for components', () => {
    expect(componentId(join(import.meta.dir, 'fixture-packages/acme-ui/src/toggle.vue'), FIXTURE)).toBe(
      'pkg:@acme/ui/src/toggle',
    )
    expect(componentId(join(FIXTURE, 'modules/trips/components/counter.vue'), FIXTURE)).toBe('trips/counter')
    // RFC 0012 §2: app-wide components are ui/<path>; views and layouts keep their path, so they are never islands
    expect(componentId(join(FIXTURE, 'ui/components/site/header.vue'), FIXTURE)).toBe('ui/site/header')
    expect(componentId(join(FIXTURE, 'modules/trips/views/plain.vue'), FIXTURE)).toBe('modules/trips/views/plain.vue')
    expect(componentId(join(FIXTURE, 'ui/layouts/default.vue'), FIXTURE)).toBe('ui/layouts/default.vue')
    expect(componentId(join(FIXTURE, 'node_modules/@acme/ui/src/menu.vue'), FIXTURE)).toBe('pkg:@acme/ui/src/menu')
  })

  test('production: hashed entry + CSS, one chunk per island, Vue shared, browser-only code', async () => {
    const { manifest } = await build()
    expect(manifest.entries.client?.js).toMatch(/^\/build\/ui\/client-[a-z0-9]{8}\.js$/)
    expect(manifest.entries.client?.css).toEqual([expect.stringMatching(/^\/build\/ui\/client-[a-z0-9]{8}\.css$/)])
    expect(Object.keys(manifest.islands).sort()).toEqual([
      'pkg:@acme/ui/src/toggle',
      'trips/counter',
      'trips/day-card',
      'trips/map-widget',
      'trips/with-id',
    ])
    // a package outside the app (a linked workspace package) is built too, under the build folder
    expect(manifest.islands['pkg:@acme/ui/src/toggle']).toMatch(
      /^\/build\/tsootr-build-entries\/[\w-]+-[a-z0-9]{8}\.js$/,
    )
    expect(manifest.runtimes?.['@acme/ui']).toMatch(/^\/build\/tsootr-build-entries\/runtime-[\w-]+-[a-z0-9]{8}\.js$/)
    expect(existsSync(join(FIXTURE, 'tsootr-build-entries'))).toBe(false) // the temporary entries are removed
    const runtime = readFileSync(join(FIXTURE, 'public', manifest.runtimes?.['@acme/ui'] ?? ''), 'utf8')
    expect(runtime).toContain('data-acme-menu')
    expect(JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8'))).toEqual(manifest)

    const css = readFileSync(join(FIXTURE, 'public', manifest.entries.client?.css?.[0] ?? ''), 'utf8')
    expect(css).toMatch(/body\s*\{\s*color:\s*#0f766e/)
    const client = readFileSync(join(FIXTURE, 'public', manifest.entries.client?.js ?? ''), 'utf8')
    // the browser entry of @tsootr/vue: no server renderer, no Node APIs, no server-side core
    for (const server of ['renderToString', 'node:', 'AsyncLocalStorage', 'compileScript'])
      expect(client).not.toContain(server)
    const island = readFileSync(join(FIXTURE, 'public', manifest.islands['trips/counter'] ?? ''), 'utf8')
    expect(island.length).toBeLessThan(5000) // Vue is in a shared chunk, not in each island
  })

  test('dev: readable names, source maps', async () => {
    const { manifest } = await build({ dev: true })
    expect(manifest.entries.client?.js).toMatch(/^\/build\/ui\/client\.js\?v=[a-z0-9]{1,8}$/)
    expect(manifest.entries.client?.css).toEqual([expect.stringMatching(/^\/build\/ui\/client\.css\?v=[a-z0-9]{1,8}$/)])
    expect(existsSync(join(OUT, 'ui/client.js.map'))).toBe(true)
  })

  test('a missing entry is a clear error', async () => {
    await expect(build({ entries: { admin: 'ui/admin.ts' } })).rejects.toThrow('ui/admin.ts does not exist')
  })
})

describe('serving the build', () => {
  let app: Application | undefined
  let call: (path: string, init?: RequestInit) => Promise<Response>
  beforeAll(async () => {
    await build()
    const h = await vueApp()
    app = h.app
    call = h.call
  })
  afterAll(async () => {
    await app?.shutdown()
    rmSync(OUT, { recursive: true, force: true })
  })

  test('public/ files: type, immutable caching for hashed files, 304, no traversal or dotfiles', async () => {
    const manifest = JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8'))
    const js = await call(manifest.entries.client.js)
    expect([js.status, js.headers.get('content-type'), js.headers.get('cache-control')]).toEqual([
      200,
      'text/javascript;charset=utf-8',
      'public, max-age=31536000, immutable',
    ])
    const img = await call('/img/dot.png')
    expect([img.status, img.headers.get('cache-control')]).toEqual([200, 'public, max-age=0, must-revalidate'])
    expect(
      (await call('/img/dot.png', { headers: { 'if-modified-since': img.headers.get('last-modified') ?? '' } })).status,
    ).toBe(304)
    // the ETag wins over If-Modified-Since: a file rewritten within the same second is not "not modified"
    const etag = img.headers.get('etag') ?? ''
    expect(etag).toMatch(/^W\/"[a-z0-9]+-[a-z0-9]+"$/)
    expect((await call('/img/dot.png', { headers: { 'if-none-match': etag } })).status).toBe(304)
    const since = img.headers.get('last-modified') ?? ''
    expect(
      (await call('/img/dot.png', { headers: { 'if-none-match': 'W/"0-0"', 'if-modified-since': since } })).status,
    ).toBe(200)
    expect((await call('/img/dot.png', { method: 'HEAD' })).headers.get('content-length')).toBe('8')
    expect((await call('/../package.json')).status).toBe(404)
    expect((await call('/%2e%2e/package.json')).status).toBe(404)
    expect((await call('/build/.hidden')).status).toBe(404)
  })
})
