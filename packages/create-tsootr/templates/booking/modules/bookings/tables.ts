import {
  amount,
  boolean,
  currency,
  id,
  integer,
  type Row,
  shortCode,
  table,
  text,
  timestamp,
  timestamps,
  uuid,
} from '@tsootr/database'
import { BookingStatus } from './states'

/** The `services` table: what can be booked, and for how long. */
export const services = table('services', {
  id: id(),
  slug: text().unique(),
  name: text(),
  minutes: integer(),
  price: amount(),
  currency: currency(),
  active: boolean().default(true),
  ...timestamps(),
})

/** The `bookings` table. `startsAt` and `endsAt` are instants; pages show them in the app's time zone. */
export const bookings = table('bookings', {
  id: id(),
  ref: shortCode('BKG'),
  serviceId: uuid(),
  startsAt: timestamp(),
  endsAt: timestamp(),
  name: text(),
  phone: text(),
  email: text().nullable(),
  status: text().oneOf(BookingStatus.values).default('confirmed'),
  remindedAt: timestamp().nullable(),
  ...timestamps(),
})

export type Service = Row<typeof services>
export type Booking = Row<typeof bookings>
