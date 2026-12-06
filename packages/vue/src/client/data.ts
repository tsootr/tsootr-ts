import type { ClientRoute } from '../shared/url'

/** What `<Assets>` puts in the page for its islands (`<script type="application/json" id="tsootr-data">`, RFC 0012 §5). */
export type PageData = {
  locale: string
  /** Locales tried for a message: the locale, its fallbacks, the default. */
  chain: string[]
  /** Messages of the namespaces the page's islands declared (`defineOptions({ lang: [...] })`), by key. */
  messages: Record<string, string>
  routes: Record<string, ClientRoute>
  /** The base for absolute URLs (`app.url`). */
  app_url?: string
  /** The app's time zone: instants show in it, as on the server (absent: UTC). */
  timezone?: string
  /** Island id → chunk URL. */
  islands: Record<string, string>
  /** What `Views.share()` gave for this page. */
  shared?: Record<string, unknown>
}

let cached: PageData | undefined
/** The data the server embedded in the page (`#tsootr-data`): locale, messages, routes, islands. Read once. */
export function pageData(): PageData {
  if (cached) return cached
  const el = typeof document === 'undefined' ? null : document.getElementById('tsootr-data')
  cached = el?.textContent
    ? (JSON.parse(el.textContent) as PageData)
    : { locale: 'en', chain: ['en'], messages: {}, routes: {}, islands: {} }
  return cached
}

/** Read `#tsootr-data` again on the next `pageData()`: after a script replaced it, and in tests. */
export function forgetPageData(): void {
  cached = undefined
}

/** A value shared with every page (`views.share(key, …)` on the server), in an island. */
export function sharedData<T = unknown>(key: string): T | undefined {
  return pageData().shared?.[key] as T | undefined
}
