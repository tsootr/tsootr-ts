# @tsootr/mail

Email with no dependencies:
- Mails are defined with `defineMail()` and written in the recipient's locale.
- An escaping `html` template means no view engine is needed.
- CSS is inlined and a plain-text part is derived automatically.
- The `Mailer` sends now, or queues the mail through `@tsootr/queue` when it is installed.

Transports: SMTP (a built-in client, with STARTTLS and AUTH), Resend, Postmark, Brevo, `log` and `array`.

```ts
// modules/invoices/mail/invoice-reminder.ts
export const invoiceReminder = defineMail({
  name: 'invoices.reminder',
  build: ({ t }, { invoice }: { invoice: Invoice }) => ({
    subject: t('invoices.mail.reminder.subject', { ref: invoice.ref }),
    html: html`<style>.due{color:#b91c1c}</style>
      <p>${t('invoices.mail.reminder.body')}</p>
      <p class="due">${formatMoney(invoice.total, invoice.currency, 'fr')}</p>`,
  }),
  preview: () => ({ invoice: sampleInvoice() }),
})

// in a handler or a job
await ctx.get(Mailer).send(invoiceReminder, { invoice }, { to: customer, locale: customer.locale })
await ctx.get(Mailer).queue(invoiceReminder, { invoice }, { to: customer })   // rendered now, sent by a worker

// config/mail.ts, listed in config/index.ts
export default (env: Env) => ({
  from: env.MAIL_FROM,
  transport: env.MAIL_TRANSPORT,           // 'smtp' | 'resend' | 'postmark' | 'brevo' | 'alibaba' | 'log' | 'array'
  transports: {
    smtp: { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, password: env.SMTP_PASSWORD },
    resend: { apiKey: env.RESEND_API_KEY },
  },
  queue: 'mail',
  previews: [invoiceReminder],
}) satisfies MailConfig
```

| | |
|---|---|
| `defineMail({ name, build(ctx, props), preview? })` | `ctx`: `{ locale, t, app }`. `build` returns `{ subject, html?, text?, attachments?, tags?, from?, replyTo?, headers? }`. Tags default to `[name]` |
| `mailer.render(mail, props, { to, cc?, bcc?, locale?, attachments? })` | The `Message` a transport sends: CSS inlined, text derived if `text` is not given |
| `mailer.send(...)` / `mailer.queue(...)` | `queue` renders now and dispatches the job `tsootr.send_mail` (5 attempts, backoff from 30 s), which joins the current transaction. Without the queue it is sent after the commit, in this process |
| `html\`…\`` | Values are escaped. Nested templates, arrays and `null`/`false` compose. `escapeHtml(text)` is also exported |
| `MailFake` | `app.swap(Mailer, new MailFake(app))`; `assertSent(mail, (message) => …)`, `assertQueued(mail, …)`, `assertNothingSent()`, `of(mail)`, `sent` |
| `alibaba` transport | Alibaba Cloud DirectMail's `SingleSendMail` API: `{ accessKeyId, accessKeySecret, region? }` (default `cn-hangzhou`; the sender's region). No Cc, at most 2 Bcc, no attachments, no custom headers: such a message throws `mail.unsupported`. For those, use DirectMail's SMTP service with the `smtp` transport |
| Attachments | `{ name, content, type?, cid? }`: `type` defaults to the extension's MIME type. With `cid`, an inline image for `<img src="cid:…">`, sent in multipart/related; `render()` fails with `mail.missing_inline` when the HTML shows a `cid:` no attachment has. smtp, resend and postmark send inline images; brevo and alibaba refuse them (`mail.unsupported`) |
| `fileAttachment(path, { name?, type?, cid? })`, `diskAttachment(disk, key, …)` | Read a file from the server or from a storage disk (anything with `get(key)`) into an attachment |
| `inlineCss`, `htmlToText`, `toMime`, `sendSmtp` | The building blocks, exported for other channels |

**Commands:**
- `mail:preview [--port]`: every mail in `mail.previews`, in each locale, as HTML and text.
- `make:mail <module> <Name>`

Queued mail runs the job's `handle` on a worker, so `MailProvider` must be listed in the worker process too.
