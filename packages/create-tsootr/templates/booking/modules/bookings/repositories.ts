import { between, gt, isNull, lt, Repository } from '@tsootr/database'
import { type Booking, bookings, type Service, services } from './tables'

/** Queries on `services`. */
export class ServiceRepository extends Repository(services) {
  /** The services on offer, by name. */
  onOffer(): Promise<Service[]> {
    return this.where({ active: true }).orderBy('name').all()
  }
}

/** Queries on `bookings`. */
export class BookingRepository extends Repository(bookings) {
  /** The confirmed bookings of a service that overlap `[from, to)`. */
  takenBetween(serviceId: string, from: Date, to: Date): Promise<Booking[]> {
    return this.where({ serviceId, status: 'confirmed', startsAt: lt(to), endsAt: gt(from) }).all()
  }

  /** Confirmed bookings starting in `[from, to]` that have not been reminded yet. */
  dueForReminder(from: Date, to: Date): Promise<Booking[]> {
    return this.where({ status: 'confirmed', startsAt: between(from, to), remindedAt: isNull() }).all()
  }
}
