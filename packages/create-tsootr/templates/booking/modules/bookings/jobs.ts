import { Clock, formatDate, v } from '@tsootr/core'
import { Mailer } from '@tsootr/mail'
import type { JobContext } from '@tsootr/queue'
import { defineJob, Queue } from '@tsootr/queue'
import { bookingConfirmed, bookingReminder } from './mail'
import { BookingRepository, ServiceRepository } from './repositories'

/** A booking, its service and its time as people read it (in the app's time zone), for the mails. */
async function mailData(ctx: JobContext, bookingId: string) {
  const booking = await ctx.get(BookingRepository).find(bookingId)
  if (!booking?.email || booking.status !== 'confirmed') return undefined
  const service = await ctx.get(ServiceRepository).findOrFail(booking.serviceId)
  const when = formatDate(
    booking.startsAt,
    { dateStyle: 'full', timeStyle: 'short' },
    { locale: 'en', tz: ctx.get(Clock).timezone },
  )
  return { booking: { ...booking, email: booking.email }, service, when }
}

/** Mail the confirmation of a booking, when the customer gave an email. */
export const sendBookingConfirmation = defineJob({
  name: 'bookings.send_confirmation',
  payload: v.object({ bookingId: v.string() }),
  async handle(ctx, { bookingId }) {
    const data = await mailData(ctx, bookingId)
    if (data) await ctx.get(Mailer).send(bookingConfirmed, data, { to: data.booking.email })
  },
})

/** Mail the reminder of one booking, then mark it reminded. */
export const sendReminder = defineJob({
  name: 'bookings.send_reminder',
  payload: v.object({ bookingId: v.string() }),
  async handle(ctx, { bookingId }) {
    const data = await mailData(ctx, bookingId)
    if (!data || data.booking.remindedAt) return
    await ctx.get(Mailer).send(bookingReminder, data, { to: data.booking.email })
    await ctx.get(BookingRepository).update(bookingId, { remindedAt: ctx.get(Clock).now() })
  },
})

/** Queue a reminder for each booking in the next 24 hours (run hourly by the schedule). */
export const queueReminders = defineJob({
  name: 'bookings.queue_reminders',
  async handle(ctx) {
    const clock = ctx.get(Clock)
    for (const booking of await ctx.get(BookingRepository).dueForReminder(clock.now(), clock.add('24h')))
      await ctx
        .get(Queue)
        .dispatch(sendReminder, { bookingId: booking.id }, { uniqueKey: `bookings.reminder:${booking.id}` })
  },
})
