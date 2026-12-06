import { defineMail, html } from '@tsootr/mail'
import type { Booking, Service } from './tables'

type Data = { booking: Pick<Booking, 'ref' | 'startsAt' | 'name'>; service: Pick<Service, 'name'>; when: string }

/** The confirmation of a booking. Preview them with `tsootr mail:preview`. */
export const bookingConfirmed = defineMail({
  name: 'bookings.confirmed',
  build: (_ctx, { booking, service, when }: Data) => ({
    subject: `Booked: ${service.name}, ${when}`,
    html: html`<p>Thank you, ${booking.name}. You are booked in for <strong>${service.name}</strong> on ${when}.</p>
      <p>Your reference is <strong>${booking.ref}</strong>.</p>`,
  }),
  preview: () => ({
    booking: { ref: 'BKG-7K2Q9F', startsAt: new Date('2027-03-01T07:00:00Z'), name: 'Amina' },
    service: { name: 'Braids' },
    when: 'Monday, March 1 at 10:00 AM',
  }),
})

/** The reminder, the day before. */
export const bookingReminder = defineMail({
  name: 'bookings.reminder',
  build: (_ctx, { service, when }: Data) => ({
    subject: `Tomorrow: ${service.name}`,
    html: html`<p>A reminder of your booking for <strong>${service.name}</strong>, ${when}. See you then!</p>`,
  }),
  preview: () => ({
    booking: { ref: 'BKG-7K2Q9F', startsAt: new Date('2027-03-01T07:00:00Z'), name: 'Amina' },
    service: { name: 'Braids' },
    when: 'Monday, March 1 at 10:00 AM',
  }),
})
