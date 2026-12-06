import { defineModule } from '@tsootr/core'
import { queueReminders, sendBookingConfirmation, sendReminder } from './jobs'
import { bookingConfirmed, bookingReminder } from './mail'
import routes from './routes'
import schedule from './schedule'

/** Bookings: the services on offer, their free times, and the appointments. */
export const bookings = defineModule({
  name: 'bookings',
  routes,
  jobs: [sendBookingConfirmation, queueReminders, sendReminder],
  schedule,
  mails: [bookingConfirmed, bookingReminder],
})

export { BookingRepository, ServiceRepository } from './repositories'
export type { Booking, Service } from './tables'
