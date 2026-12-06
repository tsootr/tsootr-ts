import { Money } from '@tsootr/core'
import { defineMail, html } from '@tsootr/mail'
import type { Invoice } from './tables'

type Data = { invoice: Pick<Invoice, 'number' | 'total' | 'currency' | 'dueOn'>; customer: string; link: string }

const amount = (i: Data['invoice']) => Money.of(i.total, i.currency).format()
const preview = (): Data => ({
  invoice: { number: 'INV-2027-0001', total: 300_100n, currency: 'KES', dueOn: '2027-03-15' },
  customer: 'Savannah Logistics Ltd',
  link: 'https://example.test/i/0190…?signature=…',
})

/** A new invoice, with the link to see it. Preview them with `tsootr mail:preview`. */
export const invoiceSent = defineMail({
  name: 'invoices.sent',
  build: (_ctx, { invoice, customer, link }: Data) => ({
    subject: `Invoice ${invoice.number}`,
    html: html`<p>Dear ${customer},</p>
      <p>Please find invoice <strong>${invoice.number}</strong> for <strong>${amount(invoice)}</strong>, due on
        ${invoice.dueOn}.</p>
      <p><a href="${link}">See the invoice</a></p>`,
  }),
  preview,
})

/** The reminder of an invoice past its due date. */
export const invoiceOverdue = defineMail({
  name: 'invoices.overdue',
  build: (_ctx, { invoice, customer, link }: Data) => ({
    subject: `Reminder: invoice ${invoice.number} is overdue`,
    html: html`<p>Dear ${customer},</p>
      <p>Invoice <strong>${invoice.number}</strong> for <strong>${amount(invoice)}</strong> was due on
        ${invoice.dueOn}. If you have paid it, thank you, and please ignore this mail.</p>
      <p><a href="${link}">See the invoice</a></p>`,
  }),
  preview,
})
