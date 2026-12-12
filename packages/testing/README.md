# @tsootr/testing

The test kit: one app per test file, isolated per test, with requests sent without a port.

```ts
import { testApp } from '@tsootr/testing'

const t = testApp({ fakes: ['mail', 'queue'] })

test('a reminder is sent and indexed', async () => {
  t.clock.travelTo('2027-03-01T08:00:00Z')
  await t.post('/invoices/42/remind').actingAs(owner).form({ note: 'Due soon' }).assertRedirect('/invoices/42')
  t.mail.assertSent(invoiceReminder, (m) => m.to[0]?.address === 'ada@acme.test')
  t.queue.assertDispatched(indexInvoice)
  await t.assertDatabaseHas('reminders', { invoiceId: '42', sentAt: new Date('2027-03-01T08:00:00Z') })
})
```

**The app.** `testApp()` builds the app with `createApp()` from the nearest `main.ts` (RFC 0002), or with `testApp({ create })`.
Once per file it applies `config` overrides, starts the app and runs the migrations.

**Before each test**, it resets:
- cookies, and anything queued with `actingAs()` or `beforeRequest()`;
- the clock: a new `FakeClock` is swapped in for `Clock`, as `t.clock`;
- the in-memory cache, locks, rate limits and sessions (Postgres ones reset with the database);
- the fakes asked for, as `t.<name>`;
- the database, according to `database`:
  - `'transaction'` (default): each test runs in a transaction rolled back after it;
  - `'truncate'`: writes really commit, and every table is emptied after the test. Use it for locks, `SKIP LOCKED` or work across connections;
  - `false`: nothing.

Swaps made with `t.swap(Token, value)` last for one test.

Each test body runs as a unit of work for the app, so factories (`await TodoFactory.create()`) and repositories work directly in it.

Run the tests with `tsootr test`. It sets `TSOOTR_ENV=test`, so `.env.test` applies (RFC 0003).

## Requests

`t.get|post|put|patch|delete(path)` builds a request. Awaiting it sends it to the `HttpKernel`, then runs the queued assertions.
- `.form(data)` posts like a browser: `a[b]` for objects, `a[]` for arrays, `a[0][b]` for rows (arrays of objects), the session's CSRF token, a Referer.
- `.json(data)` sends JSON, with the CSRF token in `X-CSRF-Token`.
- `.header()`, `.headers()`, `.withToken(token)`, `.actingAs(user)`, `.liveValidate(fields)`.
- `.follow()` follows a redirect with the same cookies.

Assertions:
- status: `assertStatus`, `assertOk`, `assertCreated`, `assertNoContent`, `assertNotFound`, `assertForbidden`, `assertUnauthorized`, `assertRedirect(to?)`, `assertProblem(status, code)`;
- body: `assertJson(subset)`, `assertSee`, `assertDontSee`;
- pages (with @tsootr/vue): `assertView(Page, (props) => …)`, the page `view()` rendered and its props;
- validation: `assertInvalid({ field: 'part of the message' })` (JSON 422 or flashed form errors), `assertOldInput`, `assertLiveValid`;
- session and headers: `assertSessionHas(key, value?)`, `assertSessionMissing`, `assertHeader`, `assertCookie`.

## Helpers

| | |
|---|---|
| `t.actingAs(user)` | Every request of the test is signed in through the session (@tsootr/auth) |
| `t.auth.user()`, `t.auth.check()` | Who is signed in after the last request |
| `t.createToken(user, { abilities })` | An API token, for `.withToken(plainText)` |
| `t.db.count(table, where)`, `t.db.find(table, id)` | `where` uses camelCase keys, and values or operators (`lte()`, `isNotNull()`) |
| `t.assertDatabaseHas`, `t.assertDatabaseMissing` | |
| `t.runSchedule()` | Runs what the schedule has due at `t.clock`'s time (@tsootr/queue) |
| `t.runJob(job, payload)` | Runs a job now, as a worker would: payload checked against its schema, errors thrown (@tsootr/queue) |
| `t.resolve(Token)`, `t.swap(Token, value)`, `t.app` | |

## Fakes

| Name | Replaces | Package |
|---|---|---|
| `events` | `EventBus`: records emits, runs no listener | core |
| `queue` | `Queue`: records dispatches (payloads checked against the job's schema) | @tsootr/queue |
| `mail` | `Mailer`: renders and records | @tsootr/mail |
| `notify` | `Notifier`: records deliveries per channel | @tsootr/notification |
| `storage` | `Storage`: in-memory disks with the same names | @tsootr/storage |

A fake's package is loaded only when the fake is asked for.
