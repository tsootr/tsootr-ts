import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { formatIcu, type Translate } from '@tsootr/validation'
import { TsootrError } from './errors'
import { Money } from './money'

// ── translator ───────────────────────────────────────────────────────────────────────────────────────
export type I18nConfig = {
  locales?: readonly string[]
  default?: string
  /** Fallback per locale, e.g. `{ it: 'en', fr: 'en' }`; the default locale is always the last resort. */
  fallback?: Record<string, string>
}

type Messages = Record<string, unknown>

const flatten = (obj: Messages, prefix = '', out: Map<string, string> = new Map()): Map<string, string> => {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out.set(key, v)
    else if (v && typeof v === 'object') flatten(v as Messages, key, out)
  }
  return out
}

/** Loads `resources/lang/<locale>.json` and `resources/lang/<locale>/<namespace>.json`, and formats messages. */
export class Translator {
  readonly locales: readonly string[]
  readonly defaultLocale: string
  private readonly fallback: Record<string, string>
  private readonly messages = new Map<string, Map<string, string>>()

  constructor(config: I18nConfig = {}, messages: Record<string, Messages> = {}) {
    this.defaultLocale = config.default ?? 'en'
    this.locales = config.locales ?? [this.defaultLocale]
    this.fallback = config.fallback ?? {}
    for (const [locale, m] of Object.entries(messages)) this.add(locale, m)
  }

  /** Read every locale's files from a directory (missing directory = no messages). */
  static fromDirectory(dir: string, config: I18nConfig = {}): Translator {
    const translator = new Translator(config)
    if (!existsSync(dir)) return translator
    // sorted: when two files define the same key, the later one wins, on every filesystem
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry)
      if (entry.endsWith('.json')) translator.add(entry.slice(0, -5), JSON.parse(readFileSync(full, 'utf8')))
      else if (statSync(full).isDirectory()) {
        for (const file of readdirSync(full)
          .filter((f) => f.endsWith('.json'))
          .sort()) {
          translator.add(entry, { [file.slice(0, -5)]: JSON.parse(readFileSync(join(full, file), 'utf8')) })
        }
      }
    }
    return translator
  }

  add(locale: string, messages: Messages): this {
    const map = this.messages.get(locale) ?? new Map<string, string>()
    for (const [k, v] of flatten(messages)) map.set(k, v)
    this.messages.set(locale, map)
    return this
  }

  /** The locales tried for a locale: itself, its fallback chain, then the default. */
  chain(locale: string): string[] {
    const out: string[] = []
    for (let l: string | undefined = locale; l && !out.includes(l); l = this.fallback[l]) out.push(l)
    if (!out.includes(this.defaultLocale)) out.push(this.defaultLocale)
    return out
  }

  /** Formatted message, or undefined if no locale in the chain has the key. */
  translate(
    key: string,
    params: Record<string, unknown> = {},
    locale: string = this.defaultLocale,
  ): string | undefined {
    for (const l of this.chain(locale)) {
      const message = this.messages.get(l)?.get(key)
      if (message !== undefined) return formatIcu(message, params, l)
    }
    return undefined
  }

  has(key: string, locale: string = this.defaultLocale): boolean {
    return this.chain(locale).some((l) => this.messages.get(l)?.has(key))
  }

  /** Raw messages under `prefix` (`'todos'`), resolved through the locale chain: what islands receive. */
  messagesFor(prefix: string, locale: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const l of this.chain(locale).reverse())
      for (const [k, v] of this.messages.get(l) ?? []) if (k === prefix || k.startsWith(`${prefix}.`)) out[k] = v
    return out
  }

  /** Pick a locale from translated content (`{ fr, en }` jsonb columns), following the fallback chain. */
  pick(value: Partial<Record<string, string>> | string | null | undefined, locale: string): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    for (const l of this.chain(locale)) if (value[l]) return value[l] as string
    return Object.values(value).find((v) => !!v) ?? ''
  }

  /** For `ValidationError.messages(...)`: validation keys in `locale`, English fallbacks otherwise. */
  validation(locale: string): Translate {
    return (key, params) => this.translate(key, params, locale)
  }

  /** Keys of one locale (for `tsootr i18n:check`). */
  keys(locale: string): string[] {
    return [...(this.messages.get(locale)?.keys() ?? [])]
  }
}

/** `formatMoney(220000n, 'EUR', ctx.locale)` or `formatMoney(money, undefined, ctx.locale)`. */
export function formatMoney(
  amount: Money | bigint | number | string,
  currency: string | undefined,
  locale: string,
): string {
  const money = amount instanceof Money ? amount : Money.of(amount, currency ?? '')
  return money.format(locale)
}

const DATE_STYLES = {
  short: { dateStyle: 'short' },
  medium: { dateStyle: 'medium' },
  long: { dateStyle: 'long' },
  full: { dateStyle: 'full' },
} as const

/**
 * `formatDate('2027-05-14', 'long', { locale: 'fr' })` → "14 mai 2027". Calendar dates (`'YYYY-MM-DD'`) are shown
 * as is; instants (`Date`) are shown in `tz` (default UTC; pass the app clock's time zone).
 */
export function formatDate(
  value: Date | string,
  style: keyof typeof DATE_STYLES | Intl.DateTimeFormatOptions,
  options: { locale: string; tz?: string },
): string {
  const calendar = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = calendar ? new Date(`${value}T12:00:00Z`) : new Date(value)
  if (Number.isNaN(date.getTime()))
    throw new TsootrError('i18n.invalid_date', `formatDate(): invalid date ${String(value)}`)
  const base = typeof style === 'string' ? DATE_STYLES[style] : style
  const timeZone = calendar ? 'UTC' : (options.tz ?? 'UTC')
  return new Intl.DateTimeFormat(options.locale, { ...base, timeZone }).format(date)
}
