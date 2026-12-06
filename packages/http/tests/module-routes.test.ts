import { afterEach, expect, test } from 'bun:test'
import { Application, Logger } from '@tsootr/core'
import { type HttpContext, HttpKernel, HttpProvider, Router, routes } from '../src'

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
})

const invoices = routes('/invoices', (r) => {
  r.get('/:id', ({ params, session }: HttpContext) => ({ id: params.id, session: session.available })).name(
    'invoices.show',
  )
})
const status = routes('/status', (r) => r.get('/', (ctx: HttpContext) => ({ session: ctx.session.available })), {
  group: false,
})

async function boot(http: Record<string, unknown> = {}) {
  app = new Application({
    configs: { app: { url: 'https://example.test', key: 'k'.repeat(32), env: 'test' }, http },
  }).useProviders([HttpProvider])
  app.singleton(Logger, () => Logger.null())
  await app.start()
  const kernel = app.resolve(HttpKernel)
  return (path: string) => kernel.handle(new Request(new URL(path, 'https://example.test')))
}

test('routes listed in http.routes join their group: web routes get the session, group: false gets none', async () => {
  const call = await boot({ routes: [invoices, status] })
  expect(await (await call('/invoices/42')).json()).toEqual({ id: '42', session: true })
  expect(await (await call('/status')).json()).toEqual({ session: false })
})

test("routes loaded after boot (a module's provider) are served without compiling by hand", async () => {
  const call = await boot()
  expect((await call('/invoices/1')).status).toBe(404)
  app?.resolve(Router).load(invoices)
  expect(await (await call('/invoices/1')).json()).toEqual({ id: '1', session: true })
})

test('RFC 0004: GET /_health answers 200 when every health check passes', async () => {
  const call = await boot()
  const res = await call('/_health')
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ status: 'ok' })
})
