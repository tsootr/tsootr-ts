import { expect } from 'bun:test'
import { type Application, SessionStore } from '@tsootr/core'
import { maybePeer, type VueModule } from './peers'

type Assertion = (res: TestResponse) => void | Promise<void>
/** The app's HTTP entry point: `HttpKernel.handle`, called without a port. */
export type Handler = (request: Request) => Promise<Response>
/** What a request needs from its test: the app, the cookies, the handler and the hooks around each request. */
export type RequestContext = {
  app: Application
  jar: CookieJar
  handle: Handler
  host: string
  before: ((r: PendingRequest) => void | Promise<void>)[]
  after: (() => Promise<void>)[]
}

/** The session cookie's name (`session.cookie`, as the http session middleware reads it). */
export const sessionCookie = (app: Application) =>
  app.config<{ cookie?: string } | undefined>('session')?.cookie ?? 'tsootr_session'

/** The session data behind the jar's session cookie, or undefined (never creates a session). */
export async function readSession(app: Application, jar: CookieJar): Promise<Record<string, unknown> | undefined> {
  const id = jar.cookies.get(sessionCookie(app))
  return id ? await app.resolve(SessionStore).read(id) : undefined
}

/** The session behind the jar (created when missing), to seed it as a request would: sign-in, CSRF token. */
export async function testSession(app: Application, jar: CookieJar) {
  const name = sessionCookie(app)
  const store = app.resolve(SessionStore)
  let id = jar.cookies.get(name)
  let data = id ? await store.read(id) : undefined
  if (!id || !data) {
    id = randomToken()
    data = {}
    jar.cookies.set(name, id)
  }
  const sessionId = id
  const current = data
  return {
    data: current,
    async write(values: Record<string, unknown>) {
      Object.assign(current, values)
      await store.write(sessionId, current, '1h')
    },
  }
}

const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')

/** Cookies kept between the requests of one test, as a browser keeps them. */
export class CookieJar {
  readonly cookies = new Map<string, string>()

  header(): string | undefined {
    return this.cookies.size ? [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') : undefined
  }

  store(res: Response): void {
    for (const c of res.headers.getSetCookie()) {
      const [pair = '', ...attrs] = c.split(';')
      const i = pair.indexOf('=')
      if (i < 0) continue
      const name = pair.slice(0, i).trim()
      const value = pair.slice(i + 1).trim()
      if (value === '' || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  clear(): void {
    this.cookies.clear()
  }
}

/** A finished request: the response, its body read once, and the session it left. */
/** A page a request rendered: its component and props. */
export type RenderedView = { page: unknown; props: Record<string, unknown> }

export class TestResponse {
  private text?: string

  constructor(
    readonly response: Response,
    readonly request: Request,
    private readonly ctx: Pick<RequestContext, 'app' | 'jar'>,
    /** The pages this request rendered with `view()` (needs @tsootr/vue), in order. */
    readonly views: RenderedView[] = [],
  ) {}

  get status(): number {
    return this.response.status
  }
  get headers(): Headers {
    return this.response.headers
  }
  async body(): Promise<string> {
    this.text ??= await this.response.clone().text()
    return this.text
  }
  async json<T = Record<string, unknown>>(): Promise<T> {
    return JSON.parse(await this.body()) as T
  }

  /** The session data after this request, flashed values included. */
  async session(): Promise<Record<string, unknown>> {
    const { _flash, ...rest } = (await readSession(this.ctx.app, this.ctx.jar)) ?? {}
    return { ...rest, ...((_flash as Record<string, unknown> | undefined) ?? {}) }
  }

  describe(): string {
    return `${this.request.method} ${new URL(this.request.url).pathname} → ${this.status}`
  }
}

/**
 * A request being built. Awaiting it sends it and runs the queued assertions:
 *
 * ```ts
 * await t.post('/invoices').form({ amount: 1200 }).assertRedirect('/invoices').assertSessionHas('success')
 * const res = await t.get('/invoices/42').assertOk()
 * ```
 */
export class PendingRequest implements PromiseLike<TestResponse> {
  private readonly hdrs = new Headers()
  private body?: BodyInit
  private readonly assertions: Assertion[] = []
  private result?: Promise<TestResponse>
  private signIn?: { user: { id: unknown }; kind?: string }
  /** Form posts carry the session's CSRF token in `_token`, as a rendered form does. */
  private formCsrf = false
  /** JSON writes carry it in `X-CSRF-Token`, as a front-end form helper does. */
  private jsonCsrf = false

  constructor(
    private readonly method: string,
    private readonly path: string | (() => Promise<string>),
    private readonly ctx: RequestContext,
  ) {}

  header(name: string, value: string): this {
    this.hdrs.set(name, value)
    return this
  }
  headers(headers: Record<string, string>): this {
    for (const [k, v] of Object.entries(headers)) this.hdrs.set(k, v)
    return this
  }
  /**
   * Send this request signed in as `user`, through the session (needs @tsootr/auth). With several kinds of users,
   * say which: `actingAs(operator, { kind: 'operator' })`.
   */
  actingAs(user: { id: unknown }, options: { kind?: string } = {}): this {
    this.signIn = { user, kind: options.kind }
    return this
  }
  /** `Authorization: Bearer <token>`. */
  withToken(token: string): this {
    return this.header('authorization', `Bearer ${token}`)
  }
  /** Only validate (`X-Tsootr-Validate`): middleware, `authorize()` and `validate()` run, the action does not. */
  liveValidate(fields: string[] | '*' = '*'): this {
    if (!this.hdrs.has('accept')) this.hdrs.set('accept', 'application/json')
    return this.header('x-tsootr-validate', fields === '*' ? '*' : fields.join(','))
  }
  /** A JSON body; also `Accept: application/json`. */
  json(data: unknown): this {
    this.jsonCsrf = true
    this.hdrs.set('content-type', 'application/json')
    if (!this.hdrs.has('accept')) this.hdrs.set('accept', 'application/json')
    this.body = JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    return this
  }
  /**
   * An HTML form post as a browser sends it: `a[b]` for objects, `a[]` for arrays of values, `a[0][b]` for rows of
   * inputs (arrays of objects), a Referer, `Accept: text/html`.
   */
  form(data: Record<string, unknown>): this {
    const params = new URLSearchParams()
    const isRow = (v: unknown) => typeof v === 'object' && v !== null && !(v instanceof Date)
    const add = (key: string, value: unknown) => {
      if (value === undefined || value === null) return
      if (Array.isArray(value)) for (const [i, v] of value.entries()) add(isRow(v) ? `${key}[${i}]` : `${key}[]`, v)
      else if (typeof value === 'object' && !(value instanceof Date))
        for (const [k, v] of Object.entries(value)) add(`${key}[${k}]`, v)
      else params.append(key, value instanceof Date ? value.toISOString() : String(value))
    }
    for (const [k, v] of Object.entries(data)) add(k, v)
    this.body = params
    this.formCsrf = true
    if (!this.hdrs.has('accept')) this.hdrs.set('accept', 'text/html')
    return this
  }

  private assert(fn: Assertion): this {
    this.assertions.push(fn)
    return this
  }
  assertStatus(status: number) {
    return this.assert(async (r) => expect(r.status, `${r.describe()}: ${await r.body()}`).toBe(status))
  }
  assertOk() {
    return this.assertStatus(200)
  }
  assertCreated() {
    return this.assertStatus(201)
  }
  assertNoContent() {
    return this.assertStatus(204)
  }
  assertNotFound() {
    return this.assertStatus(404)
  }
  assertForbidden() {
    return this.assertStatus(403)
  }
  assertUnauthorized() {
    return this.assertStatus(401)
  }
  /** A 3xx, optionally to `to` (a path matches the end of an absolute location). */
  assertRedirect(to?: string) {
    return this.assert((r) => {
      expect(r.status >= 300 && r.status < 400, `${r.describe()} is not a redirect`).toBe(true)
      if (to === undefined) return
      const location = r.headers.get('location') ?? ''
      expect(location === to || location.endsWith(to) ? to : location).toBe(to)
    })
  }
  /** A JSON body containing at least these fields (deep). */
  assertJson(subset: unknown) {
    return this.assert(async (r) => expect(await r.json()).toMatchObject(subset as object))
  }
  /** An RFC 9457 problem with this status and `code`. */
  assertProblem(status: number, code: string) {
    return this.assert(async (r) => {
      expect(r.status, `${r.describe()}: ${await r.body()}`).toBe(status)
      expect((await r.json()).code).toBe(code)
    })
  }
  /**
   * Validation errors: a 422 `errors` body for JSON, the flashed errors after a form post. Each value is the
   * expected message, or part of it.
   */
  assertInvalid(errors: Record<string, string>) {
    return this.assert(async (r) => {
      const found =
        r.status === 422
          ? ((await r.json()).errors as Record<string, string[]>)
          : (((await r.session())._errors as Record<string, string[]> | undefined) ?? {})
      for (const [field, message] of Object.entries(errors))
        expect(found[field] ?? [], `no error for "${field}" (errors: ${JSON.stringify(found)})`).toEqual(
          expect.arrayContaining([expect.stringContaining(message)]),
        )
    })
  }
  /** A live validation that passed: 204 and `X-Tsootr-Validated`. */
  assertLiveValid() {
    return this.assert(async (r) => {
      expect(r.status, `${r.describe()}: ${await r.body()}`).toBe(204)
      expect(r.headers.get('x-tsootr-validated')).toBe('1')
    })
  }
  /** The input flashed back after a failed form post. */
  assertOldInput(fields: Record<string, unknown>) {
    return this.assert(async (r) => expect((await r.session())._old ?? {}).toMatchObject(fields))
  }
  /** A session key (flashed keys included), optionally with a value. */
  assertSessionHas(key: string, value?: unknown) {
    return this.assert(async (r) => {
      const session = await r.session()
      expect(session, `session has no "${key}"`).toHaveProperty([key])
      if (value !== undefined) expect(session[key]).toEqual(value)
    })
  }
  assertSessionMissing(key: string) {
    return this.assert(async (r) => expect(await r.session()).not.toHaveProperty([key]))
  }
  /** The page was rendered with `view(Page, props)`; `fn` gets its props (use `expect` in it). */
  assertView(page: unknown, fn?: (props: Record<string, unknown>) => unknown) {
    return this.assert(async (r) => {
      const name = (v: unknown) =>
        (v as { __name?: string; name?: string } | undefined)?.__name ?? (v as { name?: string })?.name ?? 'a page'
      const found = r.views.find((v) => v.page === page)
      expect(
        found,
        `${r.describe()}: expected ${name(page)} to be rendered; rendered: ${r.views.map((v) => name(v.page)).join(', ') || 'no page'}`,
      ).toBeDefined()
      await fn?.((found as RenderedView).props)
    })
  }

  assertSee(text: string) {
    return this.assert(async (r) => expect(await r.body()).toContain(text))
  }
  assertDontSee(text: string) {
    return this.assert(async (r) => expect(await r.body()).not.toContain(text))
  }
  assertHeader(name: string, value?: string) {
    return this.assert((r) => {
      expect(r.headers.has(name), `no "${name}" header`).toBe(true)
      if (value !== undefined) expect(r.headers.get(name)).toBe(value)
    })
  }
  assertCookie(name: string) {
    return this.assert((r) =>
      expect(
        r.headers.getSetCookie().some((c) => c.startsWith(`${name}=`)),
        `no "${name}" cookie set`,
      ).toBe(true),
    )
  }

  /** Follow the redirect: a GET to its location, with the same cookies. */
  follow(): PendingRequest {
    return new PendingRequest(
      'GET',
      async () => {
        const r = await this
        const location = r.headers.get('location')
        if (!location) throw new Error(`${r.describe()} is not a redirect`)
        return location
      },
      this.ctx,
    )
  }

  private async run(): Promise<TestResponse> {
    const { app, jar } = this.ctx
    for (const hook of this.ctx.before) await hook(this)
    if (this.signIn) {
      await (await testSession(app, jar)).write({ [sessionKey(this.signIn.kind)]: String(this.signIn.user.id) })
    }
    const url = new URL(typeof this.path === 'function' ? await this.path() : this.path, `http://${this.ctx.host}`)
    const writes = !['GET', 'HEAD'].includes(this.method)
    if (this.formCsrf) {
      if (!this.hdrs.has('referer')) this.hdrs.set('referer', url.toString())
      const params = this.body as URLSearchParams
      if (!params.has('_token')) params.set('_token', await this.csrfToken())
    }
    if (this.jsonCsrf && writes && !this.hdrs.has('x-csrf-token')) this.hdrs.set('x-csrf-token', await this.csrfToken())
    const cookie = jar.header()
    if (cookie && !this.hdrs.has('cookie')) this.hdrs.set('cookie', cookie)
    // the pages this request renders (only its own: other tests' requests may render at the same time)
    const marker = Bun.randomUUIDv7()
    this.hdrs.set(TEST_REQUEST_HEADER, marker)
    const views: RenderedView[] = []
    const vue = await maybePeer<VueModule>('@tsootr/vue')
    const stop =
      vue && app.has(vue.Views)
        ? app.resolve(vue.Views).onRender((page, props, ctx) => {
            if (ctx.request.header(TEST_REQUEST_HEADER) === marker) views.push({ page, props })
          })
        : undefined
    const request = new Request(url, { method: this.method, headers: this.hdrs, body: writes ? this.body : undefined })
    let response: Response
    try {
      response = await this.ctx.handle(request)
    } finally {
      stop?.()
    }
    jar.store(response)
    for (const hook of this.ctx.after) await hook()
    const res = new TestResponse(response, request, this.ctx, views)
    for (const a of this.assertions) await a(res)
    return res
  }

  /** The session's CSRF token, creating the session and the token when needed (as rendering a form does). */
  private async csrfToken(): Promise<string> {
    const session = await testSession(this.ctx.app, this.ctx.jar)
    let token = session.data._token as string | undefined
    if (!token) {
      token = randomToken()
      await session.write({ _token: token })
    }
    return token
  }

  // biome-ignore lint/suspicious/noThenProperty: a PendingRequest is awaited to send it
  then<A = TestResponse, B = never>(
    onFulfilled?: ((value: TestResponse) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.result ??= this.run()
    return this.result.then(onFulfilled, onRejected)
  }
}

/** Marks a test request, so `assertView` sees only the pages it rendered. */
const TEST_REQUEST_HEADER = 'x-tsootr-test-request'

/** @tsootr/auth's session key, repeated here so the request helpers need no auth import. */
export const SESSION_KEY = 'auth.id'
/** The session key of a kind of user (`sessionKey()` of @tsootr/auth): `auth.id`, or `auth.id:<kind>`. */
export const sessionKey = (kind?: string): string =>
  kind === undefined || kind === 'user' ? SESSION_KEY : `${SESSION_KEY}:${kind}`
