import type { MailConfig } from '@tsootr/mail'
import type { Env } from './env'

/** The sender, and the transport that delivers mail (`MAIL_TRANSPORT`). */
export default (env: Env) =>
  ({
    from: env.MAIL_FROM,
    transport: env.MAIL_TRANSPORT,
    transports: {
      smtp: { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, password: env.SMTP_PASSWORD },
      resend: { apiKey: env.MAIL_API_KEY },
      postmark: { apiKey: env.MAIL_API_KEY },
      brevo: { apiKey: env.MAIL_API_KEY },
      alibaba: {
        accessKeyId: env.ALIBABA_ACCESS_KEY_ID,
        accessKeySecret: env.ALIBABA_ACCESS_KEY_SECRET,
        region: env.ALIBABA_MAIL_REGION,
      },
    },
  }) satisfies MailConfig
