/**
 * Composables for views and components, server side. The browser build resolves `@tsootr/vue` to versions with the
 * same names and signatures (client/index.ts), so a component renders the same on both sides. They read the current
 * render (the app, the request, the locale) from Vue's SSR context: no globals.
 */
import { formatDate as formatDateIn, formatMoney as formatMoneyIn, type SignedInUser, Translator } from '@tsootr/core'
import { route as httpRoute, Router, type UrlOptions } from '@tsootr/http'
import { type RenderState, renderState } from './render'
import { formatDurationIn } from './shared/format'

export type RequestInfo = {
  locale: string
  /** The signed-in user (set by @tsootr/auth), or null. */
  user: SignedInUser | null
  csrfToken: string
  /** First error message per field, after a failed form post. */
  errors: Record<string, string>
  /** The previous form input. */
  old: Record<string, unknown>
  /** Flashed messages (`success`, `error`, …). */
  flash: Record<string, unknown>
  url: string
  /** This page in each supported locale (for `<link rel="alternate" hreflang>`), when its route has `:locale`. */
  alternates: { locale: string; url: string }[]
  /** The CSP nonce for your own inline `<script>` / `<style>`, or ''. */
  nonce: string
  /** What `Views.share()` gave for this page. */
  shared: Record<string, unknown>
}

/** The render in progress; composables only work while a page renders on the server. */
function current(name: string): RenderState {
  const state = renderState()
  if (!state) throw new Error(`${name}() works while a page renders (in a view or component's setup)`)
  return state
}

/**
 * Ask for a Vue package's browser script on this page (its `tsootr.runtime`, built by `tsootr build`): `<Assets>`
 * adds it once, and only to pages that rendered a component calling this. For packages whose components work in
 * server views with a little JavaScript (a dialog, a menu). Does nothing in the browser.
 */
export function useRuntime(packageName: string): void {
  const state = renderState()
  if (state && !state.static) state.runtimes.add(packageName)
}

/** A value shared with every page (`views.share(key, …)`), in a server component; islands have the same. */
export function sharedData<T = unknown>(key: string): T | undefined {
  return renderState()?.shared[key] as T | undefined
}

/** The current request, read-only, on the server. Inside a hydrated island it throws: pass props instead. */
export function useRequest(): RequestInfo {
  const state = current('useRequest')
  const ctx = state.http
  if (!ctx)
    return {
      locale: state.locale,
      user: null,
      csrfToken: '',
      errors: {},
      old: {},
      flash: {},
      url: '',
      alternates: [],
      nonce: '',
      shared: state.shared,
    }
  const session = ctx.session.available ? ctx.session : undefined
  const url = new URL(ctx.request.url)
  return {
    locale: ctx.locale,
    user: (ctx as { user?: SignedInUser | null }).user ?? null,
    csrfToken: session?.token() ?? '',
    errors: session ? Object.fromEntries(Object.entries(session.errors()).map(([k, v]) => [k, v[0] ?? ''])) : {},
    old: (session?.old() as Record<string, unknown> | undefined) ?? {},
    flash: session?.flashed() ?? {},
    url: url.toString(),
    alternates: alternates(state, url),
    nonce: ctx.nonce ?? '',
    shared: state.shared,
  }
}

function alternates(state: RenderState, url: URL): RequestInfo['alternates'] {
  const ctx = state.http
  if (!ctx?.routeName || ctx.params.locale === undefined) return []
  if (!state.app.resolve(Router).byName(ctx.routeName)) return []
  return state.app.resolve(Translator).locales.map((locale) => ({
    locale,
    url: httpRoute(state.app, ctx.routeName as string, { ...ctx.params, locale }, { absolute: true }) + url.search,
  }))
}

/** Translations in the page's locale: `t(key, params)`, `tr(translatedColumn)`, and the formatters. */
export function useT() {
  const state = current('useT')
  const translator = state.app.resolve(Translator)
  const { locale } = state
  const tz = state.app.config<string | undefined>('app.timezone')
  return {
    locale,
    // a missing key shows the key, like ctx.t()
    t: (key: string, params?: Record<string, unknown>) => translator.translate(key, params, locale) ?? key,
    tr: (value: Partial<Record<string, string>> | string | null | undefined) => translator.pick(value, locale),
    formatMoney: (amount: Parameters<typeof formatMoneyIn>[0], currency?: string) =>
      formatMoneyIn(amount, currency, locale),
    formatDate: (value: Date | string, style: Parameters<typeof formatDateIn>[1] = 'medium') =>
      formatDateIn(value, style, { locale, tz }),
  }
}

/** A URL from a route name (the same rules as @tsootr/http's `route`; also available in the browser). */
export const route = (name: string, params?: Record<string, unknown>, options?: UrlOptions): string =>
  httpRoute(current('route').app, name, params, options)

/** Minutes as "2 h 30 min" (locale-aware unit names via Intl), in the page's locale. */
export const formatDuration = (minutes: number, locale?: string): string =>
  formatDurationIn(locale ?? current('formatDuration').locale, minutes)

/** An amount in minor units (or a `Money`) in the page's locale: `formatMoney('220000', 'EUR')` → `2 200,00 €`. */
export const formatMoney = (amount: Parameters<typeof formatMoneyIn>[0], currency?: string): string =>
  formatMoneyIn(amount, currency, current('formatMoney').locale)

/** A date in the page's locale and the app's time zone (calendar dates as is). */
export const formatDate = (value: Date | string, style: Parameters<typeof formatDateIn>[1] = 'medium'): string => {
  const state = current('formatDate')
  return formatDateIn(value, style, { locale: state.locale, tz: state.app.config<string | undefined>('app.timezone') })
}
