import { type HttpContext, routes } from '../../src'

/** API routes for the stateful-API tests: what the session looks like from the `api` group. */
export const apiRoutes = routes(
  '/api',
  (r) => {
    r.get('/session', ({ session }: HttpContext) => {
      if (!session.available) return { session: false }
      const visits = (session.get<number>('visits') ?? 0) + 1
      session.put('visits', visits)
      return { session: true, visits, token: session.token() }
    })
    r.post('/todos', () => ({ created: true }))
  },
  { group: 'api' },
)

/** Web routes for the CSRF exception test: a provider's callback POSTs without the session's token. */
export const webRoutes = routes('/', (r) => {
  r.post('/auth/apple/callback', () => ({ ok: true }))
  r.post('/settings', () => ({ ok: true }))
})
