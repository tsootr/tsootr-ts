import { v } from '@tsootr/core'

/** The order form. Phone numbers are stored in E.164 (`+254712345678`); national ones are read as Kenyan. */
export const PlaceOrderInput = v.object({
  productId: v.uuid(),
  quantity: v.coerce.int().min(1).max(20),
  name: v.string().trim().min(2).max(100),
  phone: v.phone({ defaultCountry: 'KE' }),
  email: v.email().optional(),
})

export type PlaceOrderInput = v.infer<typeof PlaceOrderInput>
