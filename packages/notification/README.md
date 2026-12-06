# @tsootr/notification

One notification, several channels:
- SMS, through Africa's Talking or Twilio.
- WhatsApp, through Meta's Cloud API.
- Mail, through `@tsootr/mail`.
- An in-app inbox.
- Your own channels.

Each message is built in the recipient's locale when the notification is sent. Each delivery becomes a job
(`@tsootr/queue`) and gets a record (`@tsootr/database`). All three of those packages are optional peers: their
features turn on when they are installed and their providers are listed.

```ts
// modules/invoices/notifications/invoice-overdue.ts
export const invoiceOverdue = defineNotification({
  name: 'invoices.overdue',
  messages: {
    sms: ({ t }, { invoice }: { invoice: Invoice }) => t('invoices.overdue.sms', { ref: invoice.ref }),
    whatsapp: (_ctx, { invoice }) => ({ template: 'invoice_overdue', params: [invoice.ref] }),
    mail: (_ctx, { invoice }) => ({ mail: invoiceReminder, props: { invoice } }),
    database: (_ctx, { invoice }) => ({ invoiceId: invoice.id }),
  },
  via: (to) => (to.whatsapp ? ['whatsapp', 'database'] : ['sms', 'mail', 'database']), // optional
})

// a recipient is explicit: no guessing from a row's columns
const to = { id: customer.id, email: customer.email, phone: customer.phone, locale: customer.locale }
await ctx.get(Notifier).send(to, invoiceOverdue, { invoice })

// config/notification.ts, listed in config/index.ts
export default (env: Env) => ({
  sms: { driver: 'africastalking', username: env.AT_USERNAME, apiKey: env.AT_API_KEY, from: 'SHOP' },
  whatsapp: { driver: 'cloud', phoneNumberId: env.WA_PHONE_NUMBER_ID, accessToken: env.WA_ACCESS_TOKEN },
  queue: 'notifications',
}) satisfies NotificationConfig
```

| | |
|---|---|
| `defineNotification({ name, messages, via? })` | One builder per channel: `sms` gives a string; `whatsapp` gives a string or `{ template, language?, params? }`; `mail` gives `{ mail, props }`; `database` and custom channels give any JSON. Without `via`, it uses every channel that has a message and that the recipient can be reached on |
| `notifier.send(to, notification, props)` | Resolves to the deliveries. `database` rows and delivery records join the current transaction. Other channels get one job each (`tsootr.send_notification`, 5 attempts), also in the transaction. `mail` goes to `mailer.queue()` |
| `notifier.inbox(recipientId, { unread?, limit? })`, `markRead(recipientId, ids \| 'all')` | The in-app inbox. A recipient can only mark their own notifications read |
| `notifier.extend(name, channel)` | Add or replace a channel: `{ send({ route, message, type, deliveryId }) → { id? } }`. `manual: true` channels leave the message for staff, with status `manual` |
| Drivers for `sms` / `whatsapp` | `log` (the default), `manual`, `africastalking` (`username: 'sandbox'` uses the sandbox), `twilio` (`from` or `messagingServiceSid`), `cloud` (WhatsApp, `apiVersion` defaults to `v21.0`) |
| `smsAlerts({ to, level?, waitMs?, limit? })` | A `log.targets` entry: errors by SMS through the `sms` channel, straight to the provider (no record, no job). One text of 160 characters per batch; by default a minute's wait and at most 4 texts an hour |
| `NotificationFake` | `app.swap(Notifier, new NotificationFake(app))`; `assertSent(n, (delivery) => …)`, `assertNothingSent()`, `of(n)` |

**Rules:**
- **Phone numbers:** must be E.164 (`+254712345678`). An invalid number fails at `send()`, in the request, not later on a worker.
- **WhatsApp:** free text reaches a user only within 24 hours of their last message. Outside that window, send an approved template.
- **Delivery records:** `tsootr_notification_deliveries` keeps one row per delivery with its status (`queued`, `sent`, `manual`, `failed`), the provider's message id, and the error. It also stores the route (a phone or email), so treat the table as personal data.

**Commands:** `make:notification <module> <Name>`.

**Migration:** `00000000_000003_tsootr_notifications` (module `notification`). It is registered when `@tsootr/database` is present.
