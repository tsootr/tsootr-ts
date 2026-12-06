import { type Application, TsootrError } from '@tsootr/core'

/**
 * Where a notification goes, given explicitly: `{ id: user.id, email: user.email, phone: user.phone, locale }`.
 * Phone numbers are E.164 (`+254712345678`). `whatsapp` defaults to `phone` for the whatsapp channel.
 */
export type Recipient = {
  /** Stored with deliveries and `database` notifications (the user's inbox). */
  id?: string
  email?: string
  phone?: string
  whatsapp?: string
  locale?: string
  name?: string
}

/** What message builders receive: the recipient, their locale and a translator in it. */
export type MessageContext = {
  readonly to: Recipient
  readonly locale: string
  readonly app: Application
  t(key: string, params?: Record<string, unknown>): string
}

/** A `mail` channel message: a mail from `@tsootr/mail` (`defineMail()`) and its props. */
export type MailMessage = { mail: { readonly name: string }; props: unknown }

/** A `whatsapp` channel message: free text (inside the 24 h customer window), or an approved template. */
export type WhatsAppMessage = string | { template: string; language?: string; params?: string[] }

/** The message builders of a notification, one per channel it can use. Custom channels take any JSON value. */
export type NotificationMessages<P> = {
  mail?: (ctx: MessageContext, props: P) => MailMessage
  sms?: (ctx: MessageContext, props: P) => string
  whatsapp?: (ctx: MessageContext, props: P) => WhatsAppMessage
  /** Stored in `tsootr_notifications` for an in-app inbox. */
  database?: (ctx: MessageContext, props: P) => unknown
  [channel: string]: ((ctx: MessageContext, props: P) => unknown) | undefined
}

/** A notification made by `defineNotification()`. */
export type NotificationDefinition<P = unknown> = {
  readonly name: string
  readonly messages: NotificationMessages<P>
  /** The channels for this recipient. Default: every channel with a message that the recipient can be reached on. */
  via?(to: Recipient, props: P): string[]
}

/**
 * Define a notification: one message per channel, built in the recipient's locale when it is sent.
 *
 * ```ts
 * // modules/invoices/notifications/invoice-overdue.ts
 * export const invoiceOverdue = defineNotification({
 *   name: 'invoices.overdue',
 *   messages: {
 *     sms: ({ t }, { invoice }: { invoice: Invoice }) => t('invoices.overdue.sms', { ref: invoice.ref }),
 *     whatsapp: (_ctx, { invoice }) => ({ template: 'invoice_overdue', params: [invoice.ref] }),
 *     mail: (_ctx, { invoice }) => ({ mail: invoiceReminder, props: { invoice } }),
 *     database: (_ctx, { invoice }) => ({ invoiceId: invoice.id }),
 *   },
 *   via: (to) => (to.whatsapp ? ['whatsapp', 'database'] : ['sms', 'mail', 'database']),
 * })
 *
 * await ctx.get(Notifier).send(customer, invoiceOverdue, { invoice })
 * ```
 */
export function defineNotification<P>(definition: NotificationDefinition<P>): NotificationDefinition<P> {
  if (!definition.name)
    throw new TsootrError('notification.no_name', 'defineNotification() needs a name, e.g. "invoices.overdue"')
  return definition
}

/** E.164: a plus, then 7 to 15 digits. */
export const E164 = /^\+[1-9]\d{6,14}$/

/** The route a channel needs (email, phone, whatsapp, id), or undefined when the recipient has none. */
export function routeFor(channel: string, to: Recipient): string | undefined {
  switch (channel) {
    case 'mail':
      return to.email
    case 'sms':
      return to.phone
    case 'whatsapp':
      return to.whatsapp ?? to.phone
    case 'database':
      return to.id
    default:
      return to.id ?? to.email ?? to.phone
  }
}
