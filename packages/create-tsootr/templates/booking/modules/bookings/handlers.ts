import { Clock } from '@tsootr/core'
import { Database } from '@tsootr/database'
import { type HttpContext, redirect } from '@tsootr/http'
import { Queue } from '@tsootr/queue'
import { ValidationError } from '@tsootr/validation'
import { view } from '@tsootr/vue'
import { bookableDays, dayOf, freeTimes } from './availability'
import { sendBookingConfirmation } from './jobs'
import { BookingRepository, ServiceRepository } from './repositories'
import { BookInput, DayQuery } from './schemas'
import { BookingStatus } from './states'
import BookingPage from './views/booking.vue'
import ServicePage from './views/service.vue'
import ServicesPage from './views/services.vue'

/** `GET /`: the services on offer. */
export async function listServices({ get }: HttpContext) {
  return view(ServicesPage, { services: await get(ServiceRepository).onOffer() })
}

/** `GET /services/:slug?day=…`: a service, and its free times on a day (today by default). */
export async function showService(ctx: HttpContext) {
  const service = await ctx.get(ServiceRepository).findByOrFail({ slug: ctx.params.slug, active: true })
  const days = bookableDays(ctx)
  const { day = days.first } = await ctx.request.validate(DayQuery)
  const times = await freeTimes(ctx, service, day)
  return view(ServicePage, { service, day, days, times: times.map((t) => t.toISOString()) })
}

/** `GET /services/:slug/times?day=…`: the free times as JSON, for the booking form when the day changes. */
export async function freeTimesOf(ctx: HttpContext) {
  const service = await ctx.get(ServiceRepository).findByOrFail({ slug: ctx.params.slug, active: true })
  const { day = bookableDays(ctx).first } = await ctx.request.validate(DayQuery)
  return { day, times: (await freeTimes(ctx, service, day)).map((t) => t.toISOString()) }
}

/**
 * `POST /bookings`: book a free time. The service row is locked while the time is checked and the booking written,
 * so two customers cannot get the same time: the second one is asked to pick another.
 */
export async function book(ctx: HttpContext) {
  const input = await ctx.request.validate(BookInput)
  const booking = await ctx.get(Database).transaction(async () => {
    const service = await ctx.get(ServiceRepository).lockForUpdate(input.serviceId)
    const day = dayOf(input.startsAt, ctx.get(Clock).timezone)
    const free = await freeTimes(ctx, service, day)
    if (!free.some((t) => t.getTime() === input.startsAt.getTime()))
      throw new ValidationError({ startsAt: 'This time is not free any more: pick another' })
    const booking = await ctx.get(BookingRepository).create({
      serviceId: service.id,
      startsAt: input.startsAt,
      endsAt: new Date(input.startsAt.getTime() + service.minutes * 60_000),
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
    })
    await ctx.get(Queue).dispatch(sendBookingConfirmation, { bookingId: booking.id })
    return booking
  })
  return redirect().route('bookings.show', { ref: booking.ref }).with('success', 'You are booked in.')
}

/** `GET /bookings/:ref`: a booking. The reference is the secret: it is long and random. */
export async function showBooking({ get, params }: HttpContext) {
  const booking = await get(BookingRepository).findByOrFail({ ref: params.ref })
  return view(BookingPage, { booking, service: await get(ServiceRepository).findOrFail(booking.serviceId) })
}

/** `POST /bookings/:ref/cancel`: cancel a booking; its time is free again. */
export async function cancelBooking({ get, params }: HttpContext) {
  const booking = await get(BookingRepository).findByOrFail({ ref: params.ref })
  await get(BookingRepository).transition(booking.id, 'status', BookingStatus, 'cancelled')
  return redirect().route('bookings.show', { ref: booking.ref }).with('success', 'Your booking is cancelled.')
}
