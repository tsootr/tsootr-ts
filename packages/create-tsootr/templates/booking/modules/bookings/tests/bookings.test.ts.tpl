import { expect, test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { ServiceFactory } from '../factories'
import { queueReminders, sendBookingConfirmation, sendReminder } from '../jobs'
import { bookingReminder } from '../mail'
import { BookingRepository } from '../repositories'

const t = testApp({ create: createApp, fakes: ['queue', 'mail'] })

// Sunday 28 February 2027, noon in Nairobi: Monday 1 March is open from 09:00 (06:00 UTC)
const SUNDAY_NOON = '2027-02-28T09:00:00Z'
const form = (serviceId: string, startsAt: string) => ({
  serviceId,
  startsAt,
  name: 'Amina Otieno',
  phone: '0712 345 678',
  email: 'amina@example.test',
})

test('the service page shows the free times of the day asked, in local time', async () => {
  t.clock.travelTo(SUNDAY_NOON)
  await ServiceFactory.create({ slug: 'haircut', name: 'Haircut', minutes: 30 })
  await t
    .get('/services/haircut?day=2027-03-01')
    .assertOk()
    .assertSee('data-island="bookings/booking-form"')
    .assertSee('2027-03-01T06:00:00.000Z') // 09:00 in Nairobi, the first time
  await t.get('/services/haircut/times?day=2027-02-28').assertOk().assertJson({ times: [] }) // closed on Sundays
})

test('a booking takes its time; the same time cannot be booked twice; cancelling frees it', async () => {
  t.clock.travelTo(SUNDAY_NOON)
  const service = await ServiceFactory.create({ slug: 'haircut', minutes: 30 })
  const nine = '2027-03-01T06:00:00.000Z'

  await t.post('/bookings').form(form(service.id, nine)).assertRedirect().assertSessionHas('success')
  const [booking] = await t.resolve(BookingRepository).all()
  expect(booking).toMatchObject({ phone: '+254712345678', status: 'confirmed' })
  expect(booking?.endsAt).toEqual(new Date('2027-03-01T06:30:00Z'))
  t.queue.assertDispatched(sendBookingConfirmation, (p) => p.bookingId === booking?.id)
  await t.get('/services/haircut/times?day=2027-03-01').assertOk().assertDontSee(nine)

  await t.post('/bookings').form(form(service.id, nine)).assertRedirect().assertInvalid({ startsAt: 'not free' })
  expect(await t.db.count('bookings')).toBe(1)

  await t.post(`/bookings/${booking?.ref}/cancel`).form({}).assertRedirect()
  await t.get('/services/haircut/times?day=2027-03-01').assertOk().assertSee(nine)
})

test('a time outside the opening hours or too far ahead cannot be booked', async () => {
  t.clock.travelTo(SUNDAY_NOON)
  const service = await ServiceFactory.create()
  await t.post('/bookings').form(form(service.id, '2027-03-01T03:00:00Z')).assertInvalid({ startsAt: 'not free' })
  await t.post('/bookings').form(form(service.id, '2027-06-01T06:00:00Z')).assertInvalid({ startsAt: 'not free' })
})

test('the day before, each booking gets one reminder', async () => {
  t.clock.travelTo(SUNDAY_NOON)
  const service = await ServiceFactory.create({ name: 'Braids' })
  await t.post('/bookings').form(form(service.id, '2027-03-01T06:00:00.000Z'))
  const [booking] = await t.resolve(BookingRepository).all()

  await t.runJob(queueReminders)
  t.queue.assertDispatched(sendReminder, (p) => p.bookingId === booking?.id)
  await t.runJob(sendReminder, { bookingId: booking?.id as string })
  await t.runJob(sendReminder, { bookingId: booking?.id as string })
  t.mail.assertSent(bookingReminder, (m) => m.subject === 'Tomorrow: Braids')
  expect(t.mail.sent.filter((m) => m.name === bookingReminder.name)).toHaveLength(1)
})
