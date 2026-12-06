import { defineEnv, v } from '@tsootr/core'

/**
 * The environment this app reads, checked at start-up: a missing or invalid value stops it with every problem
 * listed (RFC 0003). Values come from `.env`, then `.env.<TSOOTR_ENV>`, then the process environment.
 */
export const readEnv = () =>
  defineEnv({
    TSOOTR_ENV: v.enum(['development', 'test', 'production']).default('development'),
    TSOOTR_APP_KEY: v.secret().min(32),
    TSOOTR_APP_URL: v.url().default('http://localhost:3000'),
    TSOOTR_PROCESS: v.string().optional(),
    PORT: v.coerce.int().default(3000),
    DATABASE_URL: v.url(),
    DATABASE_POOL_MAX: v.coerce.int().default(10),
    MAIL_FROM: v.string().default('{{title}} <hello@example.test>'),
    MAIL_TRANSPORT: v.enum(['smtp', 'resend', 'postmark', 'brevo', 'log']).default('log'),
    SMTP_HOST: v.string().default('localhost'),
    SMTP_PORT: v.coerce.int().default(587),
    SMTP_USER: v.string().optional(),
    SMTP_PASSWORD: v.secret().optional(),
    MAIL_API_KEY: v.secret().optional(),
    OTEL_EXPORTER_OTLP_ENDPOINT: v.url().optional(),
    TODOS_REMINDERS_TO: v.email().default('you@example.test'),
  })

export type Env = ReturnType<typeof readEnv>
