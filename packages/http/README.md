# @tsootr/http

The HTTP kernel on Bun.serve. It provides:
- route tables per module, with groups, names and domains;
- `HttpContext` and request validation;
- responses, and errors rendered as RFC 9457 problems (JSON) or as error pages;
- health endpoints (RFC 0001);
- sessions, CSRF, flash messages and old input;
- signed URLs, throttling, locale detection and server-sent events;
- a Content-Security-Policy with nonces, a per-IP limit, an IP filter and `security.txt`.

```ts
// modules/invoices/routes.ts
const pages = routes('/', (r) => {
  r.get('/invoices/:id', showInvoice).name('invoices.show')
  r.post('/invoices', storeInvoice).name('invoices.store')
}, { middleware: [auth()] })                         // the `web` group: sessions, CSRF
const api = routes('/api/invoices', (r) => r.get('/', listInvoices), { group: 'api' })
export default [pages, api]

// modules/invoices/handlers.ts: a function of the context, or a RequestHandler class
export async function storeInvoice({ get, request }: HttpContext) {
  const input = await request.validate(NewInvoiceInput)   // 422 with the field errors, or the form again
  const invoice = await get(InvoiceRepository).create(input)
  return redirect().route('invoices.show', { id: invoice.id }).with('success', 'Saved')
}
```

| | |
|---|---|
| `routes(prefix, fn, { group?, middleware?, domain?, as? })` | `r.get/post/put/patch/delete(path, handler)`, `.name()`, `.middleware()`, `r.group()`, `r.pages()` |
| `HttpContext` | `request`, `params`, `get(X)`, `app`, `session`, `response` (headers and cookies), `auth` with @tsootr/auth |
| `request` | `validate(schema)` (the body, or the query for GET), `body()`, `query()`, `header()`, `cookie()`, `ip()`, `wantsJson()` |
| A handler returns | A value (JSON), a `Response`, `json()`, `created()`, `noContent()`, `redirect()`, `download()`, `stream()`, `sse()`, or a view with @tsootr/vue |
| `redirect()` | `.to(url)`, `.route(name, params)`, `.back()`, `.intended(fallback)`, `.away(url)`, `.with(key, message)` |
| `route(app, name, params, { signed?, expiresIn?, absolute? })` | URLs from route names; signed ones are checked by the `signed()` middleware |
| Errors | Throw `NotFoundError`, `ForbiddenError`… or `ValidationError`; `ErrorHandler` reports and renders them |
| Forms | `lines[0][qty]` fields arrive as lists of objects; `_method` overrides POST |

**Middleware** (`@tsootr/http/middleware`):
- `session()`, `csrf()`, `locale()`, `throttle('60/1m')`
- `signed()`, `cors()`, `securityHeaders()`, `bodyLimit('1mb')`, `timeout('30s')`
- `statefulApi()`: session auth for your own front end
- `csp(options)`: a Content-Security-Policy with a new nonce per request (`ctx.nonce`, which `<Assets>` puts on its
  tags). `directives` replace the defaults (`false` removes one), `reportOnly`, `reportUri`; production adds
  `upgrade-insecure-requests`. On error responses too; a response with its own policy keeps it
- `ipLimit('600/min')`: one limit over every request from an IP (429 with `Retry-After`); health probes are not counted
- `ipFilter({ allow, deny })`: 403 `http.ip_denied`; addresses and CIDR ranges, IPv4 and IPv6 (`ipInRange()`)

The same, for the whole app, in `config/http.ts`. Behind a load balancer, set `trustedProxies`, or every visitor
shares its address:

```ts
csp: { directives: { 'img-src': ["'self'", 'data:', 'https://images.example.com'] } }, // off unless set
limit: '600/min',
ipFilter: { deny: ['203.0.113.0/24'] },
securityTxt: { contact: 'mailto:security@example.com' }, // /.well-known/security.txt (RFC 9116)
```

**Commands:** `serve` (graceful shutdown on SIGTERM, RFC 0001 §5) and `routes [--json]`.
