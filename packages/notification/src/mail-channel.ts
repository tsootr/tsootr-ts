// Loaded only when @tsootr/mail is installed (an optional peer): see NotificationProvider.boot().
import type { Application } from '@tsootr/core'
// @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
import { type MailDefinition, Mailer } from '@tsootr/mail'
import type { MailMessage, Recipient } from './notification'

/** Hands a notification's mail to the Mailer, queued, in the recipient's locale. */
export const mailSender =
  (app: Application) =>
  async (message: MailMessage, to: Recipient, locale: string): Promise<void> => {
    const address = to.email as string
    await app.resolve(Mailer).queue(message.mail as MailDefinition<unknown>, message.props, {
      to: to.name ? { address, name: to.name } : address,
      locale,
    })
  }

export { Mailer }
