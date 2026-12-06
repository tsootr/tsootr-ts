import { id, type Row, table, text, timestamps } from '@tsootr/database'

/** The `customers` table. Invoices are mailed to `email`. */
export const customers = table('customers', {
  id: id(),
  name: text(),
  email: text(),
  phone: text().nullable(),
  ...timestamps(),
})

export type Customer = Row<typeof customers>
