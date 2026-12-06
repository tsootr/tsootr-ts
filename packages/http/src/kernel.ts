import { existsSync } from 'node:fs'
import {
  type Application,
  BadRequestError,
  HEALTH_CHECKS,
  type HealthCheck,
  Instrumentation,
  Logger,
  Metrics,
  NotFoundError,
  type Resolved,
  type Span,
  type Token,
  Tracer,
  Translator,
  TsootrError,
  ValidationError,
} from '@tsootr/core'
import { type Ambient, currentContext, runInContext } from '@tsootr/core/internal'
import { type HttpContext, HttpRequest, ResponseBuilder } from './context'
import type { ExceptionHandler } from './errors'
import { authorizeHandler, isHandlerClass, type RequestHandler } from './handler'
import { isResponsable, json } from './responses'
import type { Middleware, MiddlewareFn, Next, RouteDef, Router } from './router'
import { MissingSession } from './session'
import { endStreams } from './sse'
import { serveStatic } from './static'

type Compiled = {
  route: RouteDef
  path: RegExp
  domain?: RegExp
  score: number[]
  tier: number
  /** `route.wheres` as entries (empty for most routes). */
  wheres: [string, RegExp][]
}

/** A path with no parameter or wildcard, plain ASCII: `match()` finds it with a Map lookup instead of the regexes. */
const isStaticPath = (path: string) => !/[:*]/.test(path) && /^[\x20-\x7e]*$/.test(path)

const toRegExp = (pattern: string, separator: '/' | '.') =>
  new RegExp(
    `^${pattern
      .split(separator)
      .map((seg) =>
        seg.startsWith(':')
          ? `(?<${seg.slice(1)}>[^${separator === '/' ? '/' : '.'}]+)`
          : seg === '*'
            ? '(?<wildcard>.*)'
            : seg.startsWith('*')
              ? `(?<${seg.slice(1)}>.*)` // a named catch-all: `*path`
              : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join(separator === '/' ? '/' : '\\.')}$`,
    'i',
  )

/** Static segments beat parameters, parameters beat wildcards; routes with a domain come first. */
const scoreOf = (r: RouteDef) => [
  r.domain ? 1 : 0,
  ...r.path.split('/').map((s) => (s.startsWith('*') ? 0 : s.startsWith(':') ? 1 : 2)),
]
const compareScores = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? -1) - (a[i] ?? -1)
    if (d) return d
  }
  return 0
}

const decode = (v: string) => {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

/** The span handed to the request when tracing is off (`Tracer.span()` does the same). */
const NOOP_SPAN: Span = {
  name: '',
  updateName() {},
  traceId: '',
  spanId: '',
  traceparent: '',
  setAttributes() {},
  recordError() {},
  end() {},
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/

/** `X-Tsootr-Validate: email,name` → the fields; `*` or empty → `'*'` (all). */
const liveFields = (header: string): string[] | '*' => {
  const fields = header
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
  return !fields.length || fields.includes('*') ? '*' : fields
}

/**
 * Turns a `Request` into a `Response`: request id, context and scope, route matching (domain, path, method,
 * constraints), middleware, the action, result → Response, errors → ExceptionHandler. `handle()` needs no port,
 * which is how @tsootr/testing calls it; `listen()` puts it behind `Bun.serve`.
 */
export class HttpKernel {
  private compiled: Compiled[] = []
  /** Routes with a domain, which come first in `compiled` (`match()` checks them before the index). */
  private domainRoutes = 0
  /** Static routes without a domain or constraints, by `METHOD path` (lowercase: matching is case-insensitive). */
  private staticRoutes = new Map<string, RouteDef>()
  /** Middleware run for every request (before routing). */
  readonly global: Middleware[] = []
  private server?: ReturnType<typeof Bun.serve>

  constructor(
    readonly app: Application,
    readonly router: Router,
    private readonly errors: ExceptionHandler,
    private readonly log: Logger = Logger.null(),
  ) {}

  /** Serve files from this folder for GET/HEAD requests that match no route (`public/`; `http.public: false` turns it off). */
  publicDir?: string

  /** The router version last compiled: routes loaded since then trigger a recompile before the next request. */
  private compiledVersion = -1

  /** Compile the router's routes (at boot, and again whenever routes were loaded since). */
  compile(): this {
    this.compiledVersion = this.router.version
    this.router.expandPages()
    this.router.validate()
    this.compiled = this.router.routes
      .map((route) => ({
        route,
        path: toRegExp(route.path === '/' ? '' : route.path, '/'),
        domain: route.domain ? toRegExp(route.domain, '.') : undefined,
        score: scoreOf(route),
        // at the same specificity, an explicit route goes before a page file
        tier: route.meta.page ? 0 : 1,
        wheres: Object.entries(route.wheres),
      }))
      .sort((a, b) => compareScores(a.score, b.score) || b.tier - a.tier)
    this.domainRoutes = this.compiled.filter((c) => c.domain).length
    this.staticRoutes = new Map()
    for (const { route, domain, wheres } of this.compiled) {
      const path = route.path === '/' ? '' : route.path
      if (domain || wheres.length || !isStaticPath(path)) continue
      const key = `${route.method} ${path.toLowerCase()}`
      // the first in sorted order wins, as in the scan
      if (!this.staticRoutes.has(key)) this.staticRoutes.set(key, route)
    }
    return this
  }

  /** Find the route for a method, host and path; `allowed` lists methods that exist for the path (for 405). */
  match(method: string, host: string, path: string) {
    const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path
    const target = normalized === '/' ? '' : normalized
    // routes with a domain come first; when none of them answers, a static route is a Map lookup
    if (this.staticRoutes.size && !this.matchFrom(0, this.domainRoutes, method, host, target).route) {
      const key = target.toLowerCase()
      const route =
        this.staticRoutes.get(`${method} ${key}`) ??
        (method === 'HEAD' ? this.staticRoutes.get(`GET ${key}`) : undefined)
      if (route) return { route, params: {} as Record<string, string>, allowed: new Set([route.method]) }
    }
    return this.matchFrom(0, this.compiled.length, method, host, target)
  }

  /** Scan `compiled[from..to)` for the first route answering this method, host and path (already normalized). */
  private matchFrom(from: number, to: number, method: string, host: string, target: string) {
    const allowed = new Set<string>()
    for (let i = from; i < to; i++) {
      const c = this.compiled[i] as Compiled
      const d = c.domain ? c.domain.exec(host) : null
      if (c.domain && !d) continue
      const m = c.path.exec(target)
      if (!m) continue
      const params: Record<string, string> = {}
      for (const groups of [d?.groups, m.groups])
        if (groups) for (const k in groups) if (groups[k] !== undefined) params[k] = decode(groups[k] as string)
      if (c.wheres.length && c.wheres.some(([k, re]) => params[k] === undefined || !re.test(params[k]))) continue
      allowed.add(c.route.method)
      if (c.route.method === method || (method === 'HEAD' && c.route.method === 'GET'))
        return { route: c.route, params, allowed }
    }
    return { route: undefined, params: {} as Record<string, string>, allowed }
  }

  /** Handle one request (no network needed). */
  /**
   * `info.ip` is the socket address, or a function that returns it (`listen()` passes one, so the address is looked up
   * only when something reads `ctx.request.ip()`).
   */
  async handle(request: Request, info: { ip?: string | (() => string | undefined) } = {}): Promise<Response> {
    if (this.compiledVersion !== this.router.version) this.compile()
    const started = performance.now()
    const given = request.headers.get('x-request-id')
    const requestId = given && REQUEST_ID.test(given) ? given : Bun.randomUUIDv7()
    const scope = this.app.createScope()
    const url = new URL(request.url)
    const host = (request.headers.get('host') ?? url.host).replace(/:\d+$/, '').toLowerCase()
    const socketIp = info.ip
    const req = new HttpRequest(
      request,
      scope,
      () => this.clientIp(request, typeof socketIp === 'function' ? socketIp() : socketIp),
      url,
    )
    const live = request.headers.get('x-tsootr-validate')
    if (live !== null) req.liveValidation = { fields: liveFields(live) }
    const response = new ResponseBuilder()
    const { defaultLocale } = this.settings()
    const translator = this.app.resolve(Translator)
    // packages add fields to HttpContext (`auth`, `user` from @tsootr/auth) and set them in their middleware
    const ctx = {
      request: req,
      params: {},
      response,
      app: this.app,
      scope,
      id: requestId,
      kind: 'http',
      signal: request.signal,
      log: this.log.child({ requestId }),
      locale: defaultLocale,
      session: new MissingSession(),
      get: <K extends Token>(token: K) => scope.resolve(token) as Resolved<K>,
      t(key: string, params: Record<string, unknown> = {}) {
        return translator.translate(key, params, this.locale) ?? key
      },
    } satisfies Partial<HttpContext> as unknown as HttpContext

    let status = 500
    let routeName: string | undefined
    let routePath: string | undefined
    let traceId: string | undefined
    let observed: Response | undefined
    let servedFile = false
    const tracer = this.app.resolve(Tracer)
    const instrumentation = this.app.resolve(Instrumentation)
    const store: Ambient = {
      ...(currentContext() ?? {}),
      app: this.app,
      scope,
      requestId,
      locale: defaultLocale,
      http: ctx,
    }
    try {
      // a server span per request, continuing the caller's trace (W3C `traceparent`); no span when tracing is off
      const serve = async (span: Span): Promise<Response> => {
        traceId = span.traceId || undefined
        const run = async (): Promise<Response> => {
          // HTML forms can only send GET/POST: `<input name="_method" value="PUT">` spoofs the others
          let method = request.method
          if (method === 'POST' && req.isForm) {
            const spoofed = (await req.body())._method
            if (typeof spoofed === 'string' && ['PUT', 'PATCH', 'DELETE'].includes(spoofed.toUpperCase()))
              method = spoofed.toUpperCase()
          }
          const { route, params, allowed } = this.match(method, host, url.pathname)
          if (!route) {
            if (this.publicDir && (request.method === 'GET' || request.method === 'HEAD')) {
              const file = serveStatic(this.publicDir, url.pathname, request)
              if (file) {
                servedFile = true
                return file
              }
            }
            if (allowed.size) {
              const allow = [...allowed, ...(allowed.has('GET') ? ['HEAD'] : [])].join(', ')
              return json(
                { title: 'Method Not Allowed', status: 405, code: 'http.method_not_allowed', requestId },
                { status: 405, headers: { allow } },
              )
            }
            throw new NotFoundError('route')
          }
          routeName = route.name
          routePath = route.path
          // the same URL answers a submit and a live validation: caches must keep them apart
          if (route.validates || isHandlerClass(route.action)) ctx.response.header('vary', 'X-Tsootr-Validate')
          if (tracer.enabled) span.updateName(`${method} ${route.path}`)
          Object.assign(ctx.params, params)
          Object.assign(ctx, { routeName: route.name })
          return this.pipeline(ctx, route.middleware, () => this.callAction(ctx, route))
        }
        let res: Response
        try {
          res = await this.pipeline(ctx, this.global, run)
        } catch (error) {
          res = await this.errors.handle(error, ctx)
          if (res.status >= 500) span.recordError(error)
        }
        res = this.finalize(res, ctx, request.method)
        status = res.status
        // only text bodies are cloned: a cloned stream (SSE) could not be cancelled by the client
        if (instrumentation.active && !servedFile) observed = observable(res) ? res.clone() : res
        if (tracer.enabled) span.setAttributes({ 'http.response.status_code': status, 'http.route': routePath })
        return res
      }
      return await runInContext(store, () =>
        tracer.enabled
          ? tracer.span(
              request.method,
              {
                kind: 'server',
                parent: request.headers.get('traceparent') ?? undefined,
                attributes: { 'http.request.method': request.method, 'url.path': url.pathname, 'server.address': host },
              },
              serve,
            )
          : serve(NOOP_SPAN),
      )
    } finally {
      await scope.dispose()
      const ms = performance.now() - started
      const metrics = this.app.resolve(Metrics)
      if (metrics.enabled)
        metrics.record('http.server.request.duration', ms / 1000, {
          'http.request.method': request.method,
          'http.route': routePath,
          'http.response.status_code': status,
        })
      if (instrumentation.active && !servedFile) {
        const batch = { requestId, traceId, userId: store.userId === undefined ? undefined : String(store.userId) }
        const withBody = request.method !== 'GET' && request.method !== 'HEAD'
        // the payload even when the action never read it (only while something observes)
        const payload = withBody ? req.body().catch(() => req.parsedBody) : Promise.resolve(undefined)
        void Promise.all([observedBody(observed), payload]).then(([body, input]) =>
          instrumentation.report(
            'request',
            () => ({
              method: request.method,
              url: request.url,
              path: url.pathname,
              route: routeName,
              routePath,
              status,
              ms: Math.round(ms * 10) / 10,
              ip: req.ip(),
              headers: headerRecord(request.headers),
              query: req.queryAll(),
              payload: input,
              responseHeaders: observed ? headerRecord(observed.headers) : undefined,
              response: body,
            }),
            batch,
          ),
        )
      }
      if (this.log.isEnabled('info'))
        this.log.info('request', {
          method: request.method,
          path: url.pathname,
          status,
          ms: Math.round(ms * 10) / 10,
          route: routeName,
          requestId,
          ...(traceId ? { traceId } : {}),
        })
    }
  }

  /**
   * Add `ctx.response`'s headers and status and the request id. The response's own headers are edited in place, and a
   * new Response is built only when the status changes or for HEAD (or when the headers are immutable).
   */
  private finalize(res: Response, ctx: HttpContext, method: string): Response {
    const status = ctx.response.status ?? res.status
    if (status === res.status && method !== 'HEAD') {
      try {
        mergeHeaders(res.headers, ctx)
        return res
      } catch {
        // immutable headers (a response passed through from fetch()): copy below
      }
    }
    const headers = new Headers(res.headers)
    mergeHeaders(headers, ctx)
    return new Response(method === 'HEAD' ? null : res.body, { status, statusText: res.statusText, headers })
  }

  private pipeline(ctx: HttpContext, middleware: Middleware[], last: Next): Promise<Response> {
    const dispatch = (i: number): Promise<Response> => {
      const m = middleware[i]
      if (m === undefined) return last()
      const next = () => dispatch(i + 1)
      return Promise.resolve(
        isClass(m)
          ? (ctx.scope.resolve(m) as { handle: MiddlewareFn }).handle(ctx, next)
          : (m as MiddlewareFn)(ctx, next),
      )
    }
    return dispatch(0)
  }

  private async callAction(ctx: HttpContext, route: RouteDef): Promise<Response> {
    const fields = ctx.request.header('x-tsootr-validate')
    if (fields !== undefined) return this.validateOnly(ctx, route, fields)
    const action = route.action
    let result: unknown
    if (isHandlerClass(action)) {
      // a request handler: authorize, then validate, then handle with the validated input
      const handler = ctx.scope.resolve(action as never) as RequestHandler
      await authorizeHandler(handler, ctx)
      const input = await handler.validate(ctx)
      result = await handler.handle(ctx, input)
    } else if (isClass(action)) {
      const controller = ctx.scope.resolve(action) as { handle(c: HttpContext): unknown }
      result = await controller.handle(ctx)
    } else result = await (action as (c: HttpContext) => unknown)(ctx)
    return toResponse(result, ctx)
  }

  /**
   * Live validation (`X-Tsootr-Validate: email,name` or `*`): the route's declared schema checks the input; only the
   * named fields' errors are reported (422), else 204. The handler never runs.
   */
  private async validateOnly(ctx: HttpContext, route: RouteDef, header: string): Promise<Response> {
    // a request handler validates itself (authorize, then validate): unless the route declares .validates()
    const handler = !route.validates && isHandlerClass(route.action)
    if (!route.validates && !handler)
      throw new BadRequestError(
        'http.no_live_validation',
        `${route.method} ${route.path} does not support live validation: declare .validates(schema) on the route`,
      )
    const wanted = liveFields(header)
    const all = wanted === '*'
    // a live answer, valid or not (a client tells it from a real submit's 422)
    ctx.response.header('x-tsootr-validated', '1')
    try {
      // with only some fields: their errors, and Validator.after() as soon as they pass
      if (handler) {
        const instance = ctx.scope.resolve(route.action as never) as RequestHandler
        await authorizeHandler(instance, ctx)
        await instance.validate(ctx) // request.validate() there checks the asked fields (request.liveValidation)
      } else await ctx.request.validate(route.validates as never, all ? {} : { only: wanted })
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error
      const issues = error.issues.filter((i) => {
        const path = i.path.join('.')
        return all || wanted.some((f) => path === f || path.startsWith(`${f}.`))
      })
      if (issues.length) throw new ValidationError(issues)
    }
    return new Response(null, { status: 204, headers: { 'x-tsootr-validated': '1' } })
  }

  /** Config the kernel reads on every request, read once (config is frozen once the app has started). */
  private cached?: { defaultLocale: string; trustedProxies: string[] }
  private settings() {
    this.cached ??= {
      defaultLocale: this.app.config<string | undefined>('i18n.default') ?? 'en',
      trustedProxies: this.app.config<string[] | undefined>('http.trustedProxies') ?? [],
    }
    return this.cached
  }

  private clientIp(request: Request, socketIp: string | undefined): string | undefined {
    const trusted = this.settings().trustedProxies
    const loopback = socketIp === '127.0.0.1' || socketIp === '::1' || socketIp?.startsWith('::ffff:127.') === true
    const isTrusted =
      socketIp !== undefined && (trusted.includes(socketIp) || (trusted.includes('loopback') && loopback))
    const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    return isTrusted && forwarded ? forwarded : socketIp
  }

  /** Requests being handled (the action has not returned yet). */
  private inFlight = 0

  /** Serve over HTTP, or HTTPS with `tls` (paths to a PEM certificate and its key). */
  listen(options: { port?: number; hostname?: string; reusePort?: boolean; tls?: TlsFiles } = {}) {
    this.compile()
    const port = options.port ?? this.app.config<number | undefined>('http.port') ?? 3000
    const tls = options.tls ? tlsOptions(options.tls) : undefined
    this.server = Bun.serve({
      port,
      hostname: options.hostname ?? this.app.config<string | undefined>('http.host'),
      reusePort: options.reusePort,
      tls,
      maxRequestBodySize: this.app.config<number | undefined>('http.maxBodyBytes') ?? 10 * 1024 * 1024,
      fetch: async (req, server) => {
        this.inFlight++
        try {
          return await this.handle(req, { ip: () => server.requestIP(req)?.address })
        } finally {
          this.inFlight--
        }
      },
    })
    return this.server
  }

  /**
   * Stop accepting requests, end server-sent event streams, wait for in-flight requests up
   * to `timeoutMs`, then close what is left.
   */
  async stop(timeoutMs = 10_000): Promise<void> {
    const server = this.server
    if (!server) return
    this.server = undefined
    endStreams()
    const graceful = server.stop(false)
    // Bun's graceful stop can wait on bodies that are still streaming: when no action is running any more,
    // give them a moment, then close what is left
    const drained = (async () => {
      while (this.inFlight > 0) await Bun.sleep(25)
      await Bun.sleep(1000)
      return 'drained' as const
    })()
    const result = await Promise.race([
      graceful.then(() => 'stopped' as const),
      drained,
      Bun.sleep(timeoutMs).then(() => 'timeout' as const),
    ])
    if (result !== 'stopped') await server.stop(true)
  }

  /** `/health/live` and `/health/ready` (runs every check tagged `HEALTH_CHECKS`). */
  async health(kind: 'live' | 'ready'): Promise<Response> {
    if (kind === 'live') return json({ status: 'ok' })
    const checks = this.app.tagged<HealthCheck>(HEALTH_CHECKS)
    const results = await Promise.all(
      checks.map(async (c) => {
        try {
          await c.check()
          return [c.name, 'ok'] as const
        } catch (e) {
          return [c.name, (e as Error).message ?? 'failed'] as const
        }
      }),
    )
    const ok = results.every(([, r]) => r === 'ok')
    return json({ status: ok ? 'ok' : 'unavailable', checks: Object.fromEntries(results) }, { status: ok ? 200 : 503 })
  }
}

/** `ctx.response`'s headers into `headers` (cookies appended, Vary merged, others only when unset), then the id. */
function mergeHeaders(headers: Headers, ctx: HttpContext): void {
  if (ctx.response.hasHeaders)
    ctx.response.headers.forEach((v, k) => {
      if (k === 'set-cookie') headers.append(k, v)
      else if (k === 'vary' && headers.has(k)) {
        const all = new Set([...(headers.get(k) as string).split(','), ...v.split(',')].map((x) => x.trim()))
        headers.set(k, [...all].filter(Boolean).join(', '))
      } else if (!headers.has(k)) headers.set(k, v)
    })
  headers.set('x-request-id', ctx.id)
}

const OBSERVED_TYPES = /^(application\/(.+\+)?json|text\/(html|plain|xml|csv)|application\/(.+\+)?xml)/
const OBSERVED_LIMIT = 64 * 1024

/** A response body for `Instrumentation` (`request`): text types only, capped; never a stream (SSE) or a file. */
const headerRecord = (headers: Headers) => {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    out[name] = value
  })
  return out
}

const observable = (res: Response) => !!res.body && OBSERVED_TYPES.test(res.headers.get('content-type') ?? '')

async function observedBody(res: Response | undefined): Promise<string | undefined> {
  if (!res || !observable(res)) return undefined
  try {
    const text = await res.text()
    return text.length > OBSERVED_LIMIT ? `${text.slice(0, OBSERVED_LIMIT)}\n… (${text.length} characters)` : text
  } catch {
    return undefined
  }
}

/** A certificate and its private key, as paths to PEM files (`http.tls`, `TLS_CERT` / `TLS_KEY`). */
export type TlsFiles = { cert: string; key: string }

const tlsOptions = ({ cert, key }: TlsFiles) => {
  for (const [what, path] of [
    ['certificate', cert],
    ['key', key],
  ] as const) {
    if (!existsSync(path)) throw new TsootrError('http.tls_missing', `TLS ${what} not found: ${path}`)
  }
  return { cert: Bun.file(cert), key: Bun.file(key) }
}

/** Whether a function is a class (decided from its source once per function, then remembered). */
const classes = new WeakMap<object, boolean>()
const isClass = (v: unknown): v is new (...a: never[]) => unknown => {
  if (typeof v !== 'function') return false
  let known = classes.get(v)
  if (known === undefined) {
    known = /^class[\s{]/.test(Function.prototype.toString.call(v))
    classes.set(v, known)
  }
  return known
}

/** A handler's return value → Response. */
export async function toResponse(result: unknown, ctx: HttpContext): Promise<Response> {
  if (result instanceof Response) return result
  if (isResponsable(result)) return result.toResponse(ctx)
  if (result === null || result === undefined) return new Response(null, { status: 204 })
  if (typeof result === 'string')
    return new Response(result, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
  return json(result)
}
