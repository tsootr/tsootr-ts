import { afterEach, expect, test } from 'bun:test'
import { formatDate, useT } from '../src/client'
import { forgetPageData } from '../src/client/data'

/** A page whose `#tsootr-data` is `data`, as the browser entry reads it. */
function page(data: Record<string, unknown>) {
  const text = JSON.stringify({ locale: 'en', chain: ['en'], messages: {}, routes: {}, islands: {}, ...data })
  Object.assign(globalThis, {
    document: { getElementById: (id: string) => (id === 'tsootr-data' ? { textContent: text } : null) },
  })
  forgetPageData()
}

afterEach(() => {
  delete (globalThis as { document?: unknown }).document
  forgetPageData()
})

test("islands show instants in the app's time zone from the page data, as the server rendered them", () => {
  const at = '2027-05-14T06:30:00Z'
  page({ timezone: 'Africa/Nairobi' })
  expect(formatDate(at, { timeStyle: 'short' })).toBe('9:30 AM')
  expect(useT().formatDate(at, { timeStyle: 'short' })).toBe('9:30 AM')
  page({}) // no time zone given: UTC, never the browser's own
  expect(formatDate(at, { timeStyle: 'short' })).toBe('6:30 AM')
  expect(formatDate('2027-05-14', 'long')).toBe('May 14, 2027') // calendar dates as is
})
