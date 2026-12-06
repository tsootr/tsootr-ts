import { defineModule } from '@tsootr/core'
import { mailInvoice, remindOverdue } from './jobs'
import { invoiceOverdue, invoiceSent } from './mail'
import routes from './routes'
import schedule from './schedule'

/** Invoices: drafts with their lines, numbered when sent, a link for the customer, and overdue reminders. */
export const invoices = defineModule({
  name: 'invoices',
  routes,
  jobs: [mailInvoice, remindOverdue],
  schedule,
  mails: [invoiceSent, invoiceOverdue],
})

export { InvoiceRepository } from './repositories'
export type { Invoice } from './tables'
