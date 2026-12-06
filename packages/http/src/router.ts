import { type Class, TsootrError } from '@tsootr/core'
import type { Validatable } from '@tsootr/validation'
import type { HttpContext, ValidatorClass } from './context'
import type { RequestHandler } from './handler'

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'
export type Next = () => Promise<Response>
/** A middleware function, or a class with `handle(ctx, next)` built by the container. */
export type MiddlewareFn = (ctx: HttpContext, next: Next) => Response | Promise<Response>
export type MiddlewareClass = Class<{ handle(ctx: HttpContext, next: Next): Response | Promise<Response> }>
export type Middleware = MiddlewareFn | MiddlewareClass

/** What a route runs: a function of the context, a class with `handle(ctx)`, or a request handler class. */
export type Action =
  // a request handler: authorize, validate, then handle(ctx, input)
  // biome-ignore lint/suspicious/noExplicitAny: any handler, whatever its input
  Class<RequestHandler<any>> | Class<{ handle(ctx: HttpContext): unknown }> | ((ctx: HttpContext) => unknown)

export type RouteDef = {
  method: Method
  path: string
  name?: string
  domain?: string
  action: Action
  middleware: Middleware[]
  wheres: Record<string, RegExp>
  meta: Record<string, unknown>
  /** The schema live validation checks this route's input against (`.validates(schema)`). */
  validates?: Validatable | ValidatorClass
}

export type GroupOptions = {
  prefix?: string
  /** Host to match, may contain parameters: `':operator.example.com'`. */
  domain?: string
  middleware?: Middleware[]
  /** Route-name prefix: `as: 'admin'` + `.name('show')` → `admin.show`. */
  as?: string
  /** Free-form metadata for packages (e.g. `ssr: false` for @tsootr/vue). */
  [key: string]: unknown
}

const join = (a: string, b: string) => {
  const path = `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`.replace(/\/+$/, '')
  return path === '' ? '/' : path.startsWith('/') ? path : `/${path}`
}

/** The fluent handle returned by `r.get(...)`. */
export class RouteBuilder {
  constructor(
    readonly def: RouteDef,
    private readonly namePrefix: string,
  ) {}
  name(name: string): this {
    this.def.name = this.namePrefix ? `${this.namePrefix}.${name}` : name
    return this
  }
  middleware(...middleware: Middleware[]): this {
    this.def.middleware.push(...middleware)
    return this
  }
  /**
   * The schema this route validates its input with, for live validation (`form.validate()` in `@tsootr/vue`): a
   * request with `X-Tsootr-Validate` runs the route's middleware and this validation, answers 204 or 422, and never
   * calls the handler. The handler still calls `request.validate()` itself.
   */
  validates(schema: Validatable | ValidatorClass): this {
    this.def.validates = schema
    return this
  }
  /** Constrain a path or domain parameter: `.where('operator', /^[a-z0-9-]{3,40}$/)`. */
  where(param: string, pattern: RegExp): this {
    this.def.wheres[param] = pattern
    return this
  }
}

type Scope = {
  prefix: string
  domain?: string
  middleware: Middleware[]
  as: string
  meta: Record<string, unknown>
  /** The module whose routes these are: `r.pages()` reads that module's `views/` (RFC 0012 §1). */
  module?: string
}

/** Options of `r.pages()`: any group option, and `names: false` to leave the routes unnamed. */
export type PagesOptions = GroupOptions & { names?: boolean }

/**
 * A folder of page files (`r.pages('docs')`), turned into routes when the kernel compiles. `dir` is under the module's
 * `views/` (`modules/<module>/views/docs`), or under the app root for routes loaded outside a module.
 */
export type PageSet = Scope & { dir: string; names: boolean }

/** Builds the routes of a page set (set by @tsootr/vue): one GET route per page file, `meta.page` set. */
export type PageResolver = (set: PageSet) => RouteDef[]

/** What route definitions receive: `r.get(...)`, `r.group(...)`. */
export class RouteRegistrar {
  constructor(
    readonly routes: RouteDef[],
    private readonly scope: Scope = {
      prefix: '',
      middleware: [],
      as: '',
      meta: {},
    },
    private readonly pageSets: PageSet[] = [],
  ) {}

  private add(method: Method, path: string, action: Action): RouteBuilder {
    const def: RouteDef = {
      method,
      path: join(this.scope.prefix, path),
      domain: this.scope.domain,
      action,
      middleware: [...this.scope.middleware],
      wheres: {},
      meta: { ...this.scope.meta },
    }
    this.routes.push(def)
    return new RouteBuilder(def, this.scope.as)
  }

  get(path: string, action: Action) {
    return this.add('GET', path, action)
  }
  post(path: string, action: Action) {
    return this.add('POST', path, action)
  }
  put(path: string, action: Action) {
    return this.add('PUT', path, action)
  }
  patch(path: string, action: Action) {
    return this.add('PATCH', path, action)
  }
  delete(path: string, action: Action) {
    return this.add('DELETE', path, action)
  }
  options(path: string, action: Action) {
    return this.add('OPTIONS', path, action)
  }

  group(options: GroupOptions, routes: (r: RouteRegistrar) => void): void {
    routes(new RouteRegistrar(this.routes, this.inner(options), this.pageSets))
  }

  private inner(options: GroupOptions): Scope {
    const { prefix, domain, middleware, as, ...meta } = options
    return {
      prefix: join(this.scope.prefix, prefix ?? ''),
      domain: domain ?? this.scope.domain,
      middleware: [...this.scope.middleware, ...(middleware ?? [])],
      as: [this.scope.as, as].filter(Boolean).join('.'),
      meta: { ...this.scope.meta, ...meta },
      module: this.scope.module,
    }
  }

  /**
   * A route per page file under the module's `views/<dir>` (Next.js style, rendered by @tsootr/vue): `index.vue` → `/`,
   * `guides/[slug].vue` → `/guides/:slug`, `files/[...path].vue` → `/files/*path`, `(group)/` folders left out of
   * the URL, `_name` files and folders ignored. Domain, prefix, middleware and the name prefix (`as`) come from the
   * enclosing group or from `options`. An explicit route for the same method, domain and path wins: the page is not
   * registered. Pages are GET (and HEAD) routes; an optional `load()` export gives their props.
   */
  pages(dir: string, options: PagesOptions = {}): void {
    const { names, ...group } = options
    this.pageSets.push({ ...this.inner(group), dir: dir.replace(/^\/+|\/+$/g, ''), names: names !== false })
  }
}

/** The middleware group a module's routes join: `web` (session, CSRF), `api`, or none. */
export type RouteGroupName = 'web' | 'api' | false

/** A module's route table (RFC 0002 `routes` role), made by `routes()` and loaded with `Router.load()`. */
export type ModuleRoutes = {
  readonly group: RouteGroupName
  readonly options: GroupOptions
  readonly define: (r: RouteRegistrar) => void
}

/**
 * A module's routes, under a prefix and in a middleware group (`web` by default):
 *
 * ```ts
 * // modules/invoices/routes.ts
 * export default routes('/invoices', (r) => {
 *   r.post('/', createInvoice).name('invoices.create')
 *   r.get('/:id', showInvoice).name('invoices.show')
 * })
 * ```
 */
export function routes(
  prefix: string,
  define: (r: RouteRegistrar) => void,
  options: Omit<GroupOptions, 'prefix'> & { group?: RouteGroupName } = {},
): ModuleRoutes {
  const { group = 'web', ...rest } = options
  return { group, options: { ...rest, prefix }, define }
}

const isModuleRoutes = (v: unknown): v is ModuleRoutes =>
  typeof v === 'object' && v !== null && typeof (v as ModuleRoutes).define === 'function'

/** All routes of the app, with name lookup. */
export class Router {
  readonly routes: RouteDef[] = []
  /** Folders of page files (`r.pages()`), expanded into routes by `expandPages()`. */
  readonly pageSets: PageSet[] = []
  /** Page routes not registered because an explicit route has the same method, domain and path. */
  shadowed: RouteDef[] = []
  /** Turns a page set into routes: set by @tsootr/vue. */
  pageResolver?: PageResolver

  /** Middleware and options of the `web` and `api` groups (set by HttpProvider at boot). */
  readonly groups: Record<'web' | 'api', GroupOptions> = { web: {}, api: {} }
  /** Bumped by every `load()`, so the kernel knows to recompile. */
  version = 0

  /**
   * Add routes: a module's `routes()` table (joining its middleware group), or a function, optionally in a group.
   * Routes can be added after boot (a module's provider does it); the kernel recompiles before the next request.
   */
  load(
    routes: ModuleRoutes | ((r: RouteRegistrar) => void),
    options: GroupOptions & { /** The module they belong to (for `r.pages()`). */ module?: string } = {},
  ): this {
    const { module, ...group } = options
    const registrar = new RouteRegistrar(
      this.routes,
      { prefix: '', middleware: [], as: '', meta: {}, module },
      this.pageSets,
    )
    if (isModuleRoutes(routes)) {
      // the group's middleware first, then the module's own
      const base = routes.group ? this.groups[routes.group] : {}
      registrar.group(base, (r) => r.group(routes.options, routes.define))
    } else registrar.group(group, routes)
    this.version++
    return this
  }

  /**
   * (Re)build the page routes from their folders (the kernel calls it when it compiles, so explicit routes added
   * after `r.pages()` still win; `tsootr dev` calls it again when a page file is added or removed).
   */
  expandPages(): void {
    for (let i = this.routes.length - 1; i >= 0; i--) if (this.routes[i]?.meta.page) this.routes.splice(i, 1)
    this.shadowed = []
    if (!this.pageSets.length) return
    if (!this.pageResolver)
      throw new TsootrError('http.pages_need_vue', 'r.pages() renders Vue pages: add VueProvider (@tsootr/vue)')
    const key = (r: RouteDef) => `${r.method} ${r.domain ?? '*'} ${r.path.toLowerCase()}`
    const explicit = new Set(this.routes.map(key))
    for (const set of this.pageSets)
      for (const route of this.pageResolver(set)) {
        if (explicit.has(key(route))) this.shadowed.push(route)
        else this.routes.push(route)
      }
  }

  byName(name: string): RouteDef | undefined {
    return this.routes.find((r) => r.name === name)
  }

  /** Checks: duplicate names, and the same method+path+domain twice. Called when the kernel starts. */
  validate(): void {
    const names = new Set<string>()
    const keys = new Set<string>()
    for (const r of this.routes) {
      if (r.name) {
        if (names.has(r.name)) throw new TsootrError('http.duplicate_route_name', `Two routes are named "${r.name}"`)
        names.add(r.name)
      }
      const key = `${r.method} ${r.domain ?? '*'} ${r.path}`
      if (keys.has(key)) throw new TsootrError('http.duplicate_route', `Route defined twice: ${key}`)
      keys.add(key)
    }
  }
}
