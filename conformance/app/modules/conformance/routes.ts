import { Database, sql } from '@tsootr/database'
import { json, redirect, routes } from '@tsootr/http'
import { Queue } from '@tsootr/queue'
import { view } from '@tsootr/vue'
import { SERVICE } from './provider'
import IslandPage from './views/island.vue'
import StaticPage from './views/static.vue'

class Rollback extends Error {}

/** The `/_conformance/*` endpoints of the suite's contract (spec/conformance/README.md). Never in a real app. */
export default routes(
  '/_conformance',
  (r) => {
    r.get('/config', ({ app }) => ({ value: app.config<string>('conformance.value') }))

    r.get('/boot-order', ({ app }) => ({
      providers: app.bootOrder.map((p) => ({
        name: p.name,
        depends_on: ((p as { dependsOn?: { name: string }[] }).dependsOn ?? []).map((d) => d.name),
      })),
    }))

    r.get('/missing-binding', ({ get }) => get(SERVICE))

    // RFC 0012: a page with one island, the same component without hydrate, and a redirect an island follows
    r.get('/island', () => view(IslandPage))
    r.get('/static', () => view(StaticPage))
    r.post('/redirect', () => redirect().to('/_conformance/static'))

    r.get('/slow', async ({ request, get }) => {
      await Bun.sleep(Number(request.query('ms') ?? 1000))
      // db=1: the database is used after the wait, so a drain that closes it first fails the request (RFC 0001 §3)
      if (request.query('db') === '1') await get(Database).value(sql`select 1`)
      return { done: true }
    })

    r.post('/dispatch', async ({ request, get }) => {
      const body = (await request.body()) as {
        name: string
        payload: unknown
        queue?: string
        unique_key?: string
        rollback?: boolean
      }
      const options = { queue: body.queue, uniqueKey: body.unique_key }
      if (body.rollback) {
        await get(Database)
          .transaction(async () => {
            await get(Queue).dispatch(body.name, body.payload, options)
            throw new Rollback()
          })
          .catch((error) => {
            if (!(error instanceof Rollback)) throw error
          })
        return json({ id: null }, { status: 202 })
      }
      return json({ id: await get(Queue).dispatch(body.name, body.payload, options) }, { status: 202 })
    })
  },
  { group: 'api' },
)
