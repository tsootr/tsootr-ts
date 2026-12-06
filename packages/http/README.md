# @tsootr/http

The HTTP kernel on Bun.serve. It provides:
- route tables per module, with groups, names and domains;
- `HttpContext` and request validation;
- responses, and errors rendered as RFC 9457 problems (JSON) or as error pages;
- health endpoints (RFC 0001);
- sessions, CSRF, flash messages and old input;
- signed URLs, throttling, locale detection and server-sent events.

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

**Commands:** `serve` (graceful shutdown on SIGTERM, RFC 0001 §5) and `routes [--json]`.
