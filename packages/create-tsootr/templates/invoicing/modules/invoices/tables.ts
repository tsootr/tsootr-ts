import {
  amount,
  currency,
  date,
  id,
  integer,
  type Row,
  table,
  text,
  timestamp,
  timestamps,
  uuid,
} from '@tsootr/database'
import { InvoiceStatus } from './states'

/**
 * The `invoices` table. `number` is given when the invoice is sent (`INV-2027-0001`); a draft has none. `total` is
 * the sum of the lines, kept for lists.
 */
export const invoices = table('invoices', {
  id: id(),
  number: text().nullable(),
  customerId: uuid(),
  currency: currency(),
  status: text().oneOf(InvoiceStatus.values).default('draft'),
  issuedOn: date().nullable(),
  dueOn: date().nullable(),
  total: amount(),
  remindedAt: timestamp().nullable(),
  ...timestamps(),
})

/** The `invoice_lines` table: what an invoice charges for, in order. `unitPrice` is in minor units. */
export const invoiceLines = table('invoice_lines', {
  id: id(),
  invoiceId: uuid(),
  position: integer(),
  description: text(),
  quantity: integer(),
  unitPrice: amount(),
})

export type Invoice = Row<typeof invoices>
export type InvoiceLine = Row<typeof invoiceLines>
