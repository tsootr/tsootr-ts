import { states } from '@tsootr/core'

/** A booking is confirmed when made, and may be cancelled (which frees its time). */
export const BookingStatus = states({ confirmed: ['cancelled'], cancelled: [] }, { name: 'booking' })
export type BookingStatus = typeof BookingStatus.type
