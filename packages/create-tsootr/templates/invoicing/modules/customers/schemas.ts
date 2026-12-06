import { v } from '@tsootr/core'

/** The new customer form. Phone numbers are stored in E.164; national ones are read as Kenyan. */
export const NewCustomerInput = v.object({
  name: v.string().trim().min(2).max(200),
  email: v.email(),
  phone: v.phone({ defaultCountry: 'KE' }).optional(),
})
