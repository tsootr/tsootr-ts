import { beforeAll, expect, test } from 'bun:test'
import { Application, Logger } from '@tsootr/core'
import { HttpKernel, HttpProvider, Router } from '@tsootr/http'
import { VueProvider, view } from '@tsootr/vue'
// the vue package's fixture app (its .vue loader is registered on import)
import { FIXTURE, load } from '../../vue/tests/support'
import { testApp } from '../src'

// assertView() hears @tsootr/vue's Views.onRender: the pages a request rendered, with their props.
const t = testApp({
  create: () => {
    const app = new Application({
      root: FIXTURE,
      configs: { app: { env: 'test', key: 'k'.repeat(32), url: 'https://example.test' } },
    })
    app.useProviders([HttpProvider, VueProvider])
    app.singleton(Logger, () => Logger.null())
    return app
  },
  database: false,
  migrate: false,
})

let Plain: unknown
let Login: unknown

beforeAll(async () => {
  Plain = await load('views/plain')
  Login = await load('views/login')
  t.app.resolve(Router).load(
    (r) => {
      r.get('/plain', () => view(Plain as never, { greeting: 'hello' }))
      r.get('/json', () => ({ ok: true }))
    },
    { module: 'trips' },
  )
  t.app.resolve(HttpKernel).compile()
})

test('assertView: the page and its props', async () => {
  let props: Record<string, unknown> = {}
  const res = await t
    .get('/plain')
    .assertOk()
    .assertView(Plain, (p) => {
      props = p
    })
  expect(props).toEqual({ greeting: 'hello' })
  expect(res.views).toHaveLength(1)
})

test('assertView fails for another page, or a response that renders none', async () => {
  const sent = (r: PromiseLike<unknown>) => Promise.resolve(r)
  await expect(sent(t.get('/plain').assertView(Login))).rejects.toThrow(/expected .* to be rendered; rendered: /)
  await expect(sent(t.get('/json').assertView(Plain))).rejects.toThrow(/rendered: no page/)
})
