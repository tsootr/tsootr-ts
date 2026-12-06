import { afterEach, expect, test } from 'bun:test'
import { relative } from 'node:path'
import type { Application } from '@tsootr/core'
import { HttpKernel, type MiddlewareFn, Router, routeRows, urlFor } from '@tsootr/http'
import { scanPages } from '../src'
import { FIXTURE, vueApp } from './support'

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

const html = async (res: Response) => ({ status: res.status, body: await res.text() })

test('scanPages: index, nested, [param], [...catchAll], (group) folders, _ files and folders ignored', () => {
  const pages = scanPages(`${FIXTURE}/modules/trips/views/pages-docs`).map((p) => ({
    file: relative(`${FIXTURE}/modules/trips/views/pages-docs`, p.file),
    path: p.path,
    name: p.name,
  }))
  expect(pages).toEqual([
    { file: '(marketing)/pricing.vue', path: '/pricing', name: 'pricing' },
    { file: '[team]/settings.vue', path: '/:team/settings', name: 'team.settings' },
    { file: 'about.vue', path: '/about', name: 'about' },
    { file: 'files/[...path].vue', path: '/files/*path', name: 'files.path' },
    { file: 'guides/[slug].vue', path: '/guides/:slug', name: 'guides.slug' },
    { file: 'guides/index.vue', path: '/guides', name: 'guides.index' },
    { file: 'index.vue', path: '/', name: 'index' },
  ])
  expect(() => scanPages(`${FIXTURE}/modules/trips/views/nope`)).toThrow('r.pages(): no folder')
})

test('pages render; load() gives props, a 404, or a redirect; params as props; a catch-all; HEAD', async () => {
  const h = await vueApp((r) => r.pages('pages-docs', { as: 'docs' }))
  app = h.app
  expect(await html(await h.call('/'))).toMatchObject({ status: 200, body: expect.stringContaining('Docs home') })
  expect((await html(await h.call('/guides/intro'))).body).toContain('<h1>Guide intro</h1><small>intro</small>')
  expect((await h.call('/guides/missing', { headers: { accept: 'application/json' } })).status).toBe(404)
  const moved = await h.call('/guides/old')
  expect([moved.status, moved.headers.get('location')]).toEqual([302, '/guides/new'])
  expect((await html(await h.call('/files/a/b/c.txt'))).body).toContain('File a/b/c.txt')
  expect((await html(await h.call('/acme/settings'))).body).toContain('Settings of acme')
  expect((await html(await h.call('/pricing'))).body).toContain('Pricing page')
  expect((await h.call('/_card')).status).toBe(404) // not a page
  const head = await h.call('/about', { method: 'HEAD' })
  expect([head.status, await head.text()]).toEqual([200, ''])
  expect((await h.call('/about', { method: 'POST', headers: { accept: 'application/json' } })).status).toBe(405)

  // names, and URLs from them (a catch-all keeps its slashes)
  const router = h.app.resolve(Router)
  expect(urlFor(router, undefined, undefined, 'docs.guides.slug', { slug: 'intro' })).toBe('/guides/intro')
  expect(urlFor(router, undefined, undefined, 'docs.files.path', { path: 'a/b c' })).toBe('/files/a/b%20c')
  expect(urlFor(router, undefined, undefined, 'docs.index')).toBe('/')
})

test('an explicit route wins: the same path is not registered (even when defined after r.pages), a same-shaped one goes first', async () => {
  const h = await vueApp((r) => {
    r.pages('pages-docs')
    r.get('/pricing', () => 'explicit pricing') // after r.pages(): still wins
    r.get('/guides/:id', ({ params }) => `explicit guide ${params.id}`) // same shape as [slug]
  })
  app = h.app
  expect(await (await h.call('/pricing')).text()).toBe('explicit pricing')
  expect(await (await h.call('/guides/intro')).text()).toBe('explicit guide intro')
  expect((await html(await h.call('/guides'))).body).toContain('All guides') // a more specific page still answers
  const router = h.app.resolve(Router)
  expect(router.shadowed.map((r) => r.path)).toEqual(['/pricing'])
  const rows = routeRows(router)
  expect(rows.find((r) => r.path === '/about')?.action).toBe('page modules/trips/views/pages-docs/about.vue')
  expect(routeRows(router, router.shadowed, true)[0]?.action).toBe(
    'page modules/trips/views/pages-docs/(marketing)/pricing.vue (shadowed)',
  )
})

test('domain, prefix and middleware from options or the enclosing group; domain params do not leak as attributes', async () => {
  const seen: string[] = []
  const tag: MiddlewareFn = (ctx, next) => {
    seen.push(ctx.request.path)
    return next()
  }
  const h = await vueApp((r) => {
    r.pages('pages-docs', { domain: ':tenant.docs.test', as: 'tenant', names: false })
    r.group({ prefix: '/help', middleware: [tag], as: 'help' }, (r) => r.pages('pages-help'))
  })
  app = h.app
  const onDomain = await h.app
    .resolve(HttpKernel)
    .handle(new Request('https://acme.docs.test/acme/settings'), { ip: '127.0.0.1' })
  const body = await onDomain.text()
  expect(body).toContain('Settings of acme')
  expect(body).not.toContain('tenant=') // only declared props reach the page
  expect((await h.call('/acme/settings')).status).toBe(404) // only on that domain
  expect((await html(await h.call('/help'))).body).toContain('Help home')
  expect(seen).toEqual(['/help'])
  const router = h.app.resolve(Router)
  expect(router.byName('help.index')?.path).toBe('/help')
  expect(router.routes.filter((r) => r.domain).every((r) => r.name === undefined)).toBe(true)
})

test('a missing folder and two sets producing the same route fail at boot; without VueProvider, a clear error', async () => {
  await expect(vueApp((r) => r.pages('nope'))).rejects.toThrow('r.pages(): no folder')
  await expect(
    vueApp((r) => {
      r.pages('pages-help')
      r.pages('pages-help', { names: false })
    }),
  ).rejects.toThrow('Route defined twice')
  const router = new Router()
  router.load((r) => r.pages('docs'))
  expect(() => router.expandPages()).toThrow('add VueProvider')
})
