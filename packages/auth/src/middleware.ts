import { ForbiddenError, token, UnauthorizedError } from '@tsootr/core'
import { type HttpContext, type MiddlewareFn, Router, redirect, route } from '@tsootr/http'
import { Auth, type AuthDeps } from './auth'
import type { AuthConfig, KindConfig } from './config'

/** Deps for `Auth`, registered by `AuthProvider`. */
export const AUTH_DEPS = token<AuthDeps>('tsootr.auth.deps')

async function ensureAuth(ctx: HttpContext): Promise<Auth> {
  const existing = ctx.auth as Auth | undefined // unset until this middleware runs
  if (existing?.loaded) return existing
  if (!ctx.app.has(AUTH_DEPS)) throw new Error('Auth middleware needs AuthProvider in the app providers')
  const auth = new Auth(ctx, ctx.app.resolve(AUTH_DEPS))
  ctx.auth = auth
  await auth.load()
  return auth
}

/**
 * Make a route group about one kind of user, in an app with several (config/auth.ts lists them): sign-ins, `auth()`,
 * `guest()` and `ctx.auth.user()` work on that kind, and only tokens of that kind are accepted.
 *
 * ```ts
 * routes('/', (r) => { … }, { domain: 'partners.example.com', middleware: [users('operator')] })
 * ```
 */
export const users =
  (kind: string): MiddlewareFn =>
  async (ctx, next) => {
    await (await ensureAuth(ctx)).use(kind)
    return next()
  }

/** Load the user (session or Bearer token) into `ctx.auth` / `ctx.user`. In the web and api groups. */
export const authenticate = (): MiddlewareFn => async (ctx, next) => {
  await ensureAuth(ctx)
  return next()
}

/**
 * Require a signed-in user (optionally through one guard: `auth('token')`). Guests get 401 (JSON), or are sent
 * to the login page with the URL remembered for `redirect().intended()` (HTML).
 */
export const auth =
  (guard?: 'web' | 'token'): MiddlewareFn =>
  async (ctx, next) => {
    const a = await ensureAuth(ctx)
    if (a.check() && (!guard || a.guard === guard)) return next()
    if (ctx.request.wantsJson() || guard === 'token' || !ctx.session.available) throw new UnauthorizedError()
    if (ctx.request.method === 'GET') {
      const url = new URL(ctx.request.url)
      ctx.session.put('url.intended', url.pathname + url.search)
    }
    return redirect().to(loginUrl(ctx, a)).toResponse(ctx)
  }

/** Only for guests (login and register pages): signed-in users go to the kind's `home`, else `config('auth.home')`. */
export const guest = (): MiddlewareFn => async (ctx, next) => {
  const a = await ensureAuth(ctx)
  if (!a.check()) return next()
  return redirect()
    .to(kindConfig(ctx, a)?.home ?? ctx.app.config<string | undefined>('auth.home') ?? '/')
    .toResponse(ctx)
}

/** API token abilities: `ability('quotes:write')`. Session users pass; tokens need every listed ability. */
export const ability =
  (...abilities: string[]): MiddlewareFn =>
  async (ctx, next) => {
    const a = await ensureAuth(ctx)
    if (!a.check()) throw new UnauthorizedError()
    if (!abilities.every((x) => a.tokenCan(x)))
      throw new ForbiddenError('auth.token_ability', `This token lacks the ability: ${abilities.join(', ')}`)
    return next()
  }

/** A gate as middleware: `can('admin.access')`. */
export const can =
  (gate: string): MiddlewareFn =>
  async (ctx, next) => {
    await (await ensureAuth(ctx)).authorize(gate)
    return next()
  }

/** The settings of the request's kind of user (top-level settings filled in). */
const kindConfig = (ctx: HttpContext, a: Auth): KindConfig | undefined =>
  a.kind ? ctx.app.resolve(AUTH_DEPS).kinds[a.kind] : undefined

function loginUrl(ctx: HttpContext, a: Auth): string {
  const target =
    kindConfig(ctx, a)?.loginRoute ?? ctx.app.config<AuthConfig['loginRoute']>('auth.loginRoute') ?? 'login'
  if (target.startsWith('/')) return target
  return ctx.get(Router).byName(target) ? route(ctx.app, target) : '/login'
}
