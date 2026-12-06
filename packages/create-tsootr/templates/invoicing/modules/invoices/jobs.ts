import { Clock, v } from '@tsootr/core'
import { Mailer } from '@tsootr/mail'
import { defineJob, type JobContext } from '@tsootr/queue'
import { CustomerRepository } from '../customers'
import { publicUrl } from './links'
import { invoiceOverdue, invoiceSent } from './mail'
import { InvoiceRepository } from './repositories'

/** An invoice, its customer, and the customer's link, for the mails. */
async function mailData(ctx: JobContext, invoiceId: string) {
  const invoice = await ctx.get(InvoiceRepository).findOrFail(invoiceId)
  const customer = await ctx.get(CustomerRepository).findOrFail(invoice.customerId)
  return { invoice, customer, data: { invoice, customer: customer.name, link: publicUrl(ctx.app, invoice.id) } }
}

/** Mail a sent invoice to its customer. */
export const mailInvoice = defineJob({
  name: 'invoices.mail',
  payload: v.object({ invoiceId: v.string() }),
  async handle(ctx, { invoiceId }) {
    const { customer, data } = await mailData(ctx, invoiceId)
    await ctx.get(Mailer).send(invoiceSent, data, { to: customer.email })
  },
})

/** Remind customers of the invoices past their due date, once each (run daily by the schedule). */
export const remindOverdue = defineJob({
  name: 'invoices.remind_overdue',
  async handle(ctx) {
    const clock = ctx.get(Clock)
    for (const overdue of await ctx.get(InvoiceRepository).overdue(clock.today())) {
      const { customer, data } = await mailData(ctx, overdue.id)
      await ctx.get(Mailer).send(invoiceOverdue, data, { to: customer.email })
      await ctx.get(InvoiceRepository).update(overdue.id, { remindedAt: clock.now() })
    }
  },
})
