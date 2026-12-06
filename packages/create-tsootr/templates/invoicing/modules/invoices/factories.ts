import { factory } from '@tsootr/database'
import { invoices } from './tables'

/** Invoices for tests: `await InvoiceFactory.create({ customerId })`, a draft with no lines. */
export const InvoiceFactory = factory(invoices, () => ({ currency: 'KES', total: 0n }))
