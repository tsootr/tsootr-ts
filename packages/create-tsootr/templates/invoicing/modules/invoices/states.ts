import { states } from '@tsootr/core'

/** A draft is sent (and numbered), then paid; a draft or a sent invoice may be voided. */
export const InvoiceStatus = states(
  { draft: ['sent', 'void'], sent: ['paid', 'void'], paid: [], void: [] },
  { name: 'invoice' },
)
export type InvoiceStatus = typeof InvoiceStatus.type
