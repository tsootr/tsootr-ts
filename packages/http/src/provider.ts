import { join } from 'node:path'
import { fromModules, Logger, ServiceProvider, token } from '@tsootr/core'
import { httpCommands, routeRows } from './commands'
import { type ErrorHandlerClass, ExceptionHandler } from './errors'
import { HttpKernel } from './kernel'
import { bodyLimit, cors, csrf, securityHeaders, session, statefulApi } from './middleware'
import { type Middleware, type ModuleRoutes, type PageResolver, Router } from './router'

declare module '@tsootr/core' {
  interface ModuleRoles {
    /**
     * The module's route tables: `routes('/invoices', (r) => …)`, or several when they use different groups (web pages
     * and a JSON API): `[pages, api]`.
     */
    routes?: ModuleRoutes | ModuleRoutes[]
    /** Error handler classes for the module's own errors. */
    errorHandlers?: ErrorHandlerClass[]
  }
}

export type HttpConfig = {
  /** Route tables outside any module, loaded after the modules' (RFC 0002: listed explicitly, never discovered). */
  routes?: ModuleRoutes[]
  /** Error handler classes, in order: an app's own pages and JSON for some errors. */
  errorHandlers?: ErrorHandlerClass[]
  port?: number
  host?: string
  /** Time to let in-flight requests finish on shutdown. */
  shutdownTimeout?: string | number
  bodyLimit?: string | number
  /** Folder served for GET/HEAD requests no route matches (default `public`); false turns it off. */
  public?: boolean | string
  trustedProxies?: string[]
  cors?: { origins: string[]; credentials?: boolean }
  /**
   * `stateful: true` (the origin of `app.url`) or a list of origins: requests from the app's own pages to
   * `api` routes get the session and CSRF (`statefulApi()`), so islands call API routes as the signed-in user.
   * Other clients authenticate with API tokens.
   */
  api?: { stateful?: boolean | string[] }
  /** Paths of `web` routes that POST without a CSRF token (a provider's callback, such as Sign in with Apple). */
  csrf?: { except?: (string | RegExp)[] }
  /** Extra middleware for the `web` and `api` groups. */
  groups?: { web?: Middleware[]; api?: Middleware[] }
  /** Global middleware added after the defaults. */
  middleware?: Middleware[]
  /** Problem `type` URL base (default `${app.url}/errors`). */
  problemBase?: string
  /** Disable the /health endpoints. */
  health?: boolean
}

/** Tags for middleware that packages add to the `web` / `api` groups (`this.app.tag([token], WEB_MIDDLEWARE)`). */
export const WEB_MIDDLEWARE = 'http.middleware.web'
export const API_MIDDLEWARE = 'http.middleware.api'
/** What turns `r.pages()` folders into routes: bound by @tsootr/vue, given to the Router before routes compile. */
export const PAGE_RESOLVER = token<PageResolver>('http.page_resolver')

/**
 * Binds Router, ExceptionHandler and HttpKernel. At boot: sets the `web` and `api` group middleware, then loads the
 * route tables and error handlers listed in `config/http` (`routes`, `errorHandlers`). Modules may also load their
 * routes from their own provider (`router.load(routes)`); the kernel recompiles before the next request.
 */
export class HttpProvider extends ServiceProvider {
  register() {
    this.commands(httpCommands)
    this.describe('routes', () => routeRows(this.app.resolve(Router)))
    this.app.singleton(Router, () => new Router())
    this.app.singleton(ExceptionHandler, (c) => new ExceptionHandler(this.app, c.resolve(Logger)))
    this.app.singleton(
      HttpKernel,
      (c) => new HttpKernel(this.app, c.resolve(Router), c.resolve(ExceptionHandler), c.resolve(Logger)),
    )
  }

  async boot() {
    const config = this.app.config<HttpConfig | undefined>('http') ?? {}
    const kernel = this.app.resolve(HttpKernel)
    const router = this.app.resolve(Router)
    const errors = this.app.resolve(ExceptionHandler)
    for (const handler of [...fromModules(this.app.modules, 'errorHandlers'), ...(config.errorHandlers ?? [])])
      errors.use(handler)
    if (config.public !== false)
      kernel.publicDir = join(this.app.rootDir, typeof config.public === 'string' ? config.public : 'public')
    kernel.global.push(securityHeaders(), bodyLimit(config.bodyLimit ?? '1mb'), ...(config.middleware ?? []))

    if (config.health !== false) {
      // `static: false`: probes, not pages, for `tsootr build --static` (RFC 0012 §8)
      router.load((r) =>
        r.group({ static: false }, (r) => {
          // RFC 0004: the platform probes `/_health` (ready: every health check passes)
          r.get('/_health', () => kernel.health('ready')).name('health')
          r.get('/health/live', () => kernel.health('live')).name('health.live')
          r.get('/health/ready', () => kernel.health('ready')).name('health.ready')
        }),
      )
    }
    router.groups.web = {
      middleware: [
        session(),
        csrf(config.csrf),
        ...this.app.tagged<Middleware>(WEB_MIDDLEWARE),
        ...(config.groups?.web ?? []),
      ],
      group: 'web',
    }
    router.groups.api = {
      middleware: [
        ...(config.cors ? [cors(config.cors)] : []),
        ...(config.api?.stateful
          ? [statefulApi(Array.isArray(config.api.stateful) ? config.api.stateful : undefined)]
          : []),
        ...this.app.tagged<Middleware>(API_MIDDLEWARE),
        ...(config.groups?.api ?? []),
      ],
      group: 'api',
    }
    for (const m of this.app.modules)
      for (const routes of fromModules([m], 'routes').flat()) router.load(routes, { module: m.name })
    for (const routes of config.routes ?? []) router.load(routes)
    if (this.app.has(PAGE_RESOLVER)) router.pageResolver ??= this.app.resolve(PAGE_RESOLVER)
    kernel.compile()
  }

  async shutdown() {
    const timeout = this.app.config<string | number | undefined>('http.shutdownTimeout') ?? '10s'
    const { parseDuration } = await import('@tsootr/core')
    await this.app.resolve(HttpKernel).stop(parseDuration(timeout))
  }
}
