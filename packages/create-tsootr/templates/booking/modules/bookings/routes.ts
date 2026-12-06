import { routes } from '@tsootr/http'
import { book, cancelBooking, freeTimesOf, listServices, showBooking, showService } from './handlers'

/** The booking pages, in the `web` group (sessions, CSRF). */
export default routes('/', (r) => {
  r.get('/', listServices).name('bookings.services')
  r.get('/services/:slug', showService).name('bookings.service')
  r.get('/services/:slug/times', freeTimesOf).name('bookings.times')
  r.post('/bookings', book).name('bookings.book')
  r.get('/bookings/:ref', showBooking).name('bookings.show')
  r.post('/bookings/:ref/cancel', cancelBooking).name('bookings.cancel')
})
