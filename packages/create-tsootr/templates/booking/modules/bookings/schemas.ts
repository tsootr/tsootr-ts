import { v } from '@tsootr/core'

/** `?day=2027-03-01` on the service page and the free times. */
export const DayQuery = v.object({ day: v.date().optional() })

/** The booking form. Phone numbers are stored in E.164 (`+254712345678`); national ones are read as Kenyan. */
export const BookInput = v.object({
  serviceId: v.uuid(),
  startsAt: v.datetime(),
  name: v.string().trim().min(2).max(100),
  phone: v.phone({ defaultCountry: 'KE' }),
  email: v.email().optional(),
})

export type BookInput = v.infer<typeof BookInput>
