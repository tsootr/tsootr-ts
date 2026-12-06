import type { DatabaseConfig } from '@tsootr/database'
import type { HttpConfig } from '@tsootr/http'
import type { MailConfig } from '@tsootr/mail'
import type { TelemetryConfig } from '@tsootr/telemetry'
import { type Env, readEnv } from './env'

/** The app's config, one namespace per concern (RFC 0003 §4). Code reads it with `app.config('todos.remindersTo')`. */
export function configs(env: Env = readEnv()) {
  return {
    app: { name: '{{title}}', env: env.TSOOTR_ENV, key: env.TSOOTR_APP_KEY, url: env.TSOOTR_APP_URL, timezone: 'UTC' },
    http: { port: env.PORT } satisfies HttpConfig,
    database: { url: env.DATABASE_URL, pool: { max: env.DATABASE_POOL_MAX } } satisfies DatabaseConfig,
    mail: {
      from: env.MAIL_FROM,
      transport: env.MAIL_TRANSPORT,
      transports: {
        smtp: { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, password: env.SMTP_PASSWORD },
        resend: { apiKey: env.MAIL_API_KEY },
        postmark: { apiKey: env.MAIL_API_KEY },
        brevo: { apiKey: env.MAIL_API_KEY },
      },
    } satisfies MailConfig,
    telemetry: {
      process: env.TSOOTR_PROCESS,
      otlp: env.OTEL_EXPORTER_OTLP_ENDPOINT ? { endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT } : false,
    } satisfies TelemetryConfig,
    todos: { remindersTo: env.TODOS_REMINDERS_TO },
  }
}
