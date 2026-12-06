// @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
import { Notifier } from '@tsootr/notification'
import type { OtpSender } from './otp'

/**
 * Codes go straight to the `sms` / `whatsapp` channel of `@tsootr/notification`, in the request: the user is
 * waiting for them, and a code must never sit in a job payload or a delivery record.
 * A WhatsApp channel needs an approved authentication template named `otp_code` (one parameter: the code).
 */
export function notificationSender(
  notifier: Notifier,
  t: (key: string, params: object, locale?: string) => string,
): OtpSender {
  return async ({ destination, code, channel, locale, expiresInMinutes, purpose }) => {
    const message =
      channel === 'whatsapp'
        ? { template: 'otp_code', language: locale, params: [code] }
        : t('auth.otp.sms', { code, minutes: expiresInMinutes }, locale)
    await notifier
      .channel(channel)
      .send({ route: destination, message, type: `auth.otp.${purpose}`, deliveryId: Bun.randomUUIDv7() })
  }
}

export { Notifier }
