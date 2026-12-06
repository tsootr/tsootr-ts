# @tsootr/http

Per-module route tables, request handlers, request validation, responses, error rendering (problem+json), sessions,
CSRF, form errors with old input, throttling and locale detection, on `Bun.serve`.

```ts
// modules/invoices/routes.ts
export default routes('/invoices', (r) => {
  r.post('/', CreateInvoice).name('invoices.create') // a RequestHandler: authorize, validate, handle
  r.get('/:id', showInvoice).name('invoices.show')
})

// modules/invoices/handlers.ts
export async function showInvoice(ctx: HttpContext) {
  const invoice = await ctx.get(InvoiceRepository).findOrFail(ctx.params.id)
  return { invoice, title: ctx.t('invoices.title') }
}

// config/http.ts: route tables are listed explicitly (RFC 0002)
export default defineConfig({ routes: [invoices, customers] })
```

- Full reference: [api.md](./api.md)
- Spec: [RFC 0001 Context](../../../../spec/rfcs/0001-lifecycle.md), [RFC 0002 Layout](../../../../spec/rfcs/0002-project-layout.md)
