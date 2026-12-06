import { expect, test } from 'bun:test'
import { FakeClock } from '@tsootr/core'
import { freeSlots } from '../slots'

const hours = { opens: '09:00', closes: '12:00', days: [1, 2, 3, 4, 5, 6] }
const nairobi = (at: string) => new FakeClock('Africa/Nairobi', at)
const times = (slots: Date[]) => slots.map((s) => s.toISOString().slice(11, 16)) // in UTC: Nairobi is UTC+3

test('every slot from opening that ends by closing, in local time', () => {
  const clock = nairobi('2027-02-28T12:00:00Z') // a Sunday: the Monday is bookable
  expect(times(freeSlots(clock, '2027-03-01', 60, hours, []))).toEqual(['06:00', '07:00', '08:00'])
  expect(times(freeSlots(clock, '2027-03-01', 45, hours, []))).toEqual(['06:00', '06:45', '07:30', '08:15'])
})

test('closed days, times already past, and bookings are not free', () => {
  expect(freeSlots(nairobi('2027-02-27T12:00:00Z'), '2027-02-28', 60, hours, [])).toEqual([]) // Sunday
  const monday = nairobi('2027-03-01T06:30:00Z') // 09:30 in Nairobi
  const taken = [{ startsAt: new Date('2027-03-01T07:30:00Z'), endsAt: new Date('2027-03-01T08:00:00Z') }]
  expect(times(freeSlots(monday, '2027-03-01', 30, hours, taken))).toEqual(['07:00', '08:00', '08:30'])
})
