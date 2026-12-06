import { v } from '@tsootr/core'

/** A row of the line items. Every field is optional: the form posts blank rows, which are dropped. */
const LineInput = v.object({
  description: v.string().trim().max(200).optional(),
  quantity: v.int().min(1).max(100_000).default(1),
  unitPrice: v
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,3})?$/)
    .optional(),
})

/** The new invoice form: from the island as JSON, or posted as a plain form (`lines[0][description]`…). */
export const NewInvoiceInput = v.object({
  customerId: v.uuid(),
  dueOn: v.date().optional(),
  lines: v.array(LineInput),
})

export type NewInvoiceInput = v.infer<typeof NewInvoiceInput>
