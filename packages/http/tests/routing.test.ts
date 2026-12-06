import { afterEach, describe, expect, test } from 'bun:test'
import { type Application, Encrypter, inject } from '@tsootr/core'
import { type HttpContext, routes as moduleRoutes, Router, route, urlFor, verifySignedUrl } from '../src'
import { signed } from '../src/middleware'
import { httpApp } from './support'

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

// a module's route table, written the way modules/operators/routes.ts would be
const operatorRoutes = moduleRoutes(
  '/operators',
  (r) => {
    r.get('/', () => ({ action: 'index' })).name('operators.index')
    r.post('/', () => ({ action: 'store' })).name('operators.store')
    r.get('/:operator', ({ params }) => ({ action: 'show', operator: params.operator })).name('operators.show')
    r.patch('/:operator', ({ params }) => ({ action: 'update', operator: params.operator })).name('operators.update')
    r.delete('/:operator', () => null).name('operators.destroy')
  },
  { group: false },
)

@inject()
class ReleaseStageController {
  handle({ params }: HttpContext) {
    return { released: params.booking }
  }
}

const routes = (r: Parameters<Parameters<typeof httpApp>[0]>[0]) => {
  r.get('/', () => 'home').name('home')
  r.group({ prefix: '/:locale', as: 'public' }, (r) => {
    r.get('/circuits/:slug', ({ params }) => params).name('circuits.show')
    r.get('/circuits/new', () => 'static beats param').name('circuits.new')
  })
  r.post('/admin/bookings/:booking/release', ReleaseStageController).name('admin.bookings.release')
  r.group({ domain: 'api.example.test', prefix: '/v1', as: 'api' }, (r) => {
    r.get('/quotes', () => ({ api: true })).name('quotes.index')
  })
  r.group({ domain: ':operator.example.test', as: 'operator-site' }, (r) => {
    r.get('/', ({ params }) => ({ site: params.operator }))
      .name('home')
      .where('operator', /^[a-z0-9-]{3,40}$/)
  })
  r.get('/download/:file', ({ params }) => params.file)
    .name('download')
    .middleware(signed())
}

/** The routes above plus the operators module, loaded the way HttpProvider loads `http.routes`. */
const withModule = async () => {
  const h = await httpApp(routes)
  h.app.resolve(Router).load(operatorRoutes)
  return h
}

describe('routing (guide 05)', () => {
  test('groups with prefix params, names, static beats parameter', async () => {
    const h = await httpApp(routes)
    app = h.app
    expect(await (await h.call('/fr/circuits/tana-isalo')).json()).toEqual({ locale: 'fr', slug: 'tana-isalo' })
    expect(await (await h.call('/fr/circuits/new')).text()).toBe('static beats param')
    expect(await (await h.call('/')).text()).toBe('home')
    expect(await (await h.call('/fr/circuits/tana-isalo/')).json()).toEqual({ locale: 'fr', slug: 'tana-isalo' }) // trailing slash
  })

  test("a module's routes() table, function handlers and single-action classes", async () => {
    const h = await withModule()
    app = h.app
    expect(await (await h.call('/operators')).json()).toEqual({ action: 'index' })
    expect(await (await h.call('/operators/op1')).json()).toEqual({ action: 'show', operator: 'op1' })
    expect(await (await h.call('/operators', { method: 'POST' })).json()).toEqual({ action: 'store' })
    expect(await (await h.call('/operators/op1', { method: 'PATCH' })).json()).toEqual({
      action: 'update',
      operator: 'op1',
    })
    expect((await h.call('/operators/op1', { method: 'DELETE' })).status).toBe(204)
    expect(await (await h.call('/admin/bookings/b9/release', { method: 'POST' })).json()).toEqual({ released: 'b9' })
  })

  test('domain routing: fixed host, host parameters with constraints; others fall through', async () => {
    const h = await httpApp(routes)
    app = h.app
    expect(await (await h.call('/v1/quotes', { host: 'api.example.test' })).json()).toEqual({ api: true })
    expect((await h.call('/v1/quotes')).status).toBe(404)
    expect(await (await h.call('/', { host: 'ravinala-tours.example.test' })).json()).toEqual({
      site: 'ravinala-tours',
    })
    expect(await (await h.call('/', { host: 'ab.example.test' })).text()).toBe('home') // constraint fails → the domain-less route
  })

  test('405 with Allow, HEAD falls back to GET (no body), 404 as problem+json', async () => {
    const h = await withModule()
    app = h.app
    const r405 = await h.call('/operators/op1', { method: 'PUT' })
    expect(r405.status).toBe(405)
    expect(r405.headers.get('allow')).toBe('GET, PATCH, DELETE, HEAD')
    const head = await h.call('/', { method: 'HEAD' })
    expect([head.status, await head.text()]).toEqual([200, ''])
    const r404 = await h.call('/nope', { headers: { accept: 'application/json' } })
    expect(r404.status).toBe(404)
    expect(r404.headers.get('content-type')).toContain('application/problem+json')
    expect(await r404.json()).toMatchObject({
      status: 404,
      code: 'route.not_found',
      type: 'https://example.test/errors/route.not_found',
    })
  })

  test('route(): paths, query, other domains absolute, missing params explained', async () => {
    const h = await withModule()
    app = h.app
    expect(route(h.app, 'public.circuits.show', { locale: 'it', slug: 'tana-isalo' })).toBe('/it/circuits/tana-isalo')
    expect(route(h.app, 'operators.show', { operator: 'op 1' }, { query: { tab: 'docs' } })).toBe(
      '/operators/op%201?tab=docs',
    )
    expect(route(h.app, 'home', { ref: 'x' })).toBe('/?ref=x') // unknown params become query
    expect(route(h.app, 'api.quotes.index')).toBe('https://api.example.test/v1/quotes')
    expect(route(h.app, 'operator-site.home', { operator: 'ravinala-tours' })).toBe(
      'https://ravinala-tours.example.test/',
    )
    expect(route(h.app, 'home', {}, { absolute: true })).toBe('https://example.test/')
    expect(() => route(h.app, 'operators.show')).toThrow('Route "operators.show" needs parameter "operator"')
    expect(() => route(h.app, 'nope')).toThrow('No route named "nope"')
  })

  test('signed URLs: valid, tampered, expired', async () => {
    const h = await httpApp(routes)
    app = h.app
    const url = route(h.app, 'download', { file: 'trip-pack.pdf' }, { signed: true, expiresIn: '30m' })
    expect(url).toMatch(/^https:\/\/example\.test\/download\/trip-pack\.pdf\?expires=\d+&signature=/)
    expect(await (await h.call(url)).text()).toBe('trip-pack.pdf')
    expect((await h.call(url.replace('trip-pack', 'other'))).status).toBe(403)
    const key = 'k'.repeat(32)
    const expired = urlFor(
      h.app.resolve(Router),
      'https://example.test',
      key,
      'download',
      { file: 'x' },
      { signed: true, expiresIn: '1s' },
    )
    expect(verifySignedUrl(expired, key, Date.now() + 5000)).toBe(false)
    expect(verifySignedUrl(expired, 'another key', Date.now())).toBe(false)

    // after a key rotation (APP_KEY new, the old one in APP_PREVIOUS_KEYS) the link still opens
    h.app.swap(Encrypter, new Encrypter('n'.repeat(32), [key]))
    expect((await h.call(url)).status).toBe(200)
    expect(route(h.app, 'download', { file: 'x' }, { signed: true })).not.toContain(
      urlFor(h.app.resolve(Router), 'https://example.test', key, 'download', { file: 'x' }, { signed: true }).split(
        'signature=',
      )[1],
    )
    h.app.swap(Encrypter, new Encrypter('n'.repeat(32)))
    expect((await h.call(url)).status).toBe(403) // the old key removed: the link stops working
  })

  test('duplicate route names are refused at compile', async () => {
    const h = await httpApp((r) => {
      r.get('/a', () => 1).name('x')
      r.get('/b', () => 2).name('x')
    }).catch((e: Error) => e)
    expect((h as Error).message).toBe('Two routes are named "x"')
  })
})

test("r.pages() in a module's routes records the module, so the resolver reads its views/ folder", () => {
  const router = new Router()
  const seen: { dir: string; module?: string; prefix: string }[] = []
  router.pageResolver = (set) => {
    seen.push({ dir: set.dir, module: set.module, prefix: set.prefix })
    return []
  }
  router.load(
    moduleRoutes('/docs', (r) => r.pages('/guides/')),
    { module: 'docs' },
  )
  router.load((r) => r.pages('site'))
  router.expandPages()
  expect(seen).toEqual([
    { dir: 'guides', module: 'docs', prefix: '/docs' },
    { dir: 'site', module: undefined, prefix: '/' },
  ])
})

test('a module may declare several route tables, one per group: web pages and a JSON API', async () => {
  const { Application, defineModule, Logger } = await import('@tsootr/core')
  const { HttpKernel, HttpProvider } = await import('../src')
  const todos = defineModule({
    name: 'todos',
    routes: [
      moduleRoutes('/', (r) => r.post('/', () => 'page').name('todos.page')),
      moduleRoutes('/todos', (r) => r.post('/', () => ({ api: true })).name('todos.create'), { group: 'api' }),
    ],
  })
  const created = new Application({
    root: '/nonexistent-tsootr-test-root',
    modules: [todos],
    configs: { app: { url: 'https://example.test', key: 'k'.repeat(32), env: 'test' } },
  }).useProviders([HttpProvider])
  created.singleton(Logger, () => Logger.null())
  await created.start()
  app = created
  const kernel = created.resolve(HttpKernel).compile()
  const post = (path: string) => kernel.handle(new Request(`https://example.test${path}`, { method: 'POST' }))
  expect((await post('/')).status).toBe(419) // web group: CSRF
  expect(await (await post('/todos')).json()).toEqual({ api: true }) // api group: none
})
