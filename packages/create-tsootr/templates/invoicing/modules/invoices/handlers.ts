import { Clock, Money } from '@tsootr/core'
import { Database } from '@tsootr/database'
import { type HttpContext, redirect } from '@tsootr/http'
import { Queue } from '@tsootr/queue'
import { ValidationError } from '@tsootr/validation'
import { Views, view } from '@tsootr/vue'
import { CustomerRepository } from '../customers'
import { lineTotal, parseAmount } from './amounts'
import { mailInvoice } from './jobs'
import { publicUrl } from './links'
import { InvoiceLineRepository, InvoiceRepository } from './repositories'
import { NewInvoiceInput } from './schemas'
import { InvoiceStatus } from './states'
import InvoiceFile from './views/file.vue'
import InvoicesPage from './views/index.vue'
import NewInvoicePage from './views/new.vue'
import PublicInvoicePage from './views/public.vue'
import InvoicePage from './views/show.vue'

/** An invoice, its lines with their totals, and its customer: what the pages and the file show. */
async function invoiceData({ get }: Pick<HttpContext, 'get'>, id: unknown) {
  const invoice = await get(InvoiceRepository).findOrFail(id)
  const lines = (await get(InvoiceLineRepository).of(invoice.id)).map((l) => ({
    ...l,
    total: lineTotal(l, invoice.currency).amount,
  }))
  return { invoice, lines, customer: await get(CustomerRepository).findOrFail(invoice.customerId) }
}

/** `GET /`: the latest invoices. */
export async function listInvoices({ get }: HttpContext) {
  const names = new Map((await get(CustomerRepository).byName()).map((c) => [c.id, c.name]))
  const invoices = (await get(InvoiceRepository).latest()).map((i) => ({ ...i, customer: names.get(i.customerId) }))
  return view(InvoicesPage, { invoices })
}

/** `GET /invoices/new`: the new invoice form. */
export async function createInvoice({ app, get }: HttpContext) {
  const customers = (await get(CustomerRepository).byName()).map((c) => ({ id: c.id, name: c.name }))
  return view(NewInvoicePage, { customers, currency: app.config<string>('invoices.currency') })
}

/** `POST /invoices`: save a draft from the rows that have a description. */
export async function storeInvoice({ app, get, request }: HttpContext) {
  const input = await request.validate(NewInvoiceInput)
  const currency = app.config<string>('invoices.currency')
  const errors: Record<string, string> = {}
  input.lines.forEach((l, i) => {
    if (l.description && !l.unitPrice) errors[`lines.${i}.unitPrice`] = 'Enter a price'
  })
  const lines = input.lines.filter((l) => l.description)
  if (!lines.length) errors.lines = 'Add at least one line'
  if (Object.keys(errors).length) throw new ValidationError(errors)
  await get(CustomerRepository).findOrFail(input.customerId)

  const priced = lines.map((l, position) => ({
    position,
    description: l.description as string,
    quantity: l.quantity,
    unitPrice: parseAmount(l.unitPrice as string, currency).amount,
  }))
  const invoice = await get(Database).transaction(async () => {
    const invoice = await get(InvoiceRepository).create({
      customerId: input.customerId,
      currency,
      dueOn: input.dueOn ?? null,
      total: Money.sum(
        priced.map((l) => lineTotal(l, currency)),
        currency,
      ).amount,
    })
    await get(InvoiceLineRepository).createMany(priced.map((l) => ({ ...l, invoiceId: invoice.id })))
    return invoice
  })
  return redirect().route('invoices.show', { id: invoice.id }).with('success', 'Draft saved')
}

/** `GET /invoices/:id`. */
export async function showInvoice(ctx: HttpContext) {
  const data = await invoiceData(ctx, ctx.params.id)
  const link = data.invoice.status === 'draft' ? null : publicUrl(ctx.app, data.invoice.id)
  return view(InvoicePage, { ...data, link })
}

/**
 * `POST /invoices/:id/send`: number the invoice, date it, and mail it to the customer, in one transaction. The due
 * date defaults to `invoices.payWithinDays` from today.
 */
export async function sendInvoice({ app, get, params }: HttpContext) {
  const clock = get(Clock)
  const invoices = get(InvoiceRepository)
  await invoices.transition(params.id, 'status', InvoiceStatus, 'sent', async (invoice) => {
    const issuedOn = clock.today()
    await invoices.update(invoice.id, {
      number: await invoices.nextNumber(Number(issuedOn.slice(0, 4))),
      issuedOn,
      dueOn: invoice.dueOn ?? clock.today(app.config<number>('invoices.payWithinDays')),
    })
    await get(Queue).dispatch(mailInvoice, { invoiceId: invoice.id })
  })
  return redirect().route('invoices.show', { id: params.id }).with('success', 'Sent')
}

/** `POST /invoices/:id/paid`. */
export async function markPaid({ get, params }: HttpContext) {
  await get(InvoiceRepository).transition(params.id, 'status', InvoiceStatus, 'paid')
  return redirect().route('invoices.show', { id: params.id }).with('success', 'Marked as paid')
}

/** `GET /invoices/:id/download`: the invoice as one HTML file (styles and images inside), to keep or print. */
export async function downloadInvoice(ctx: HttpContext) {
  const data = await invoiceData(ctx, ctx.params.id)
  const html = await ctx.get(Views).standalone(InvoiceFile, data)
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': `attachment; filename="${data.invoice.number ?? 'draft'}.html"`,
    },
  })
}

/** `GET /i/:id?signature=…`: the customer's view, from the link in the mail. Drafts are never shown. */
export async function publicInvoice(ctx: HttpContext) {
  const data = await invoiceData(ctx, ctx.params.id)
  if (data.invoice.status === 'draft') return redirect().route('login')
  return view(PublicInvoicePage, data)
}
