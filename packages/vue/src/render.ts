import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Application, Logger, Translator } from '@tsootr/core'
import { type HttpContext, type Responsable, Router } from '@tsootr/http'
import { Comment, type Component, createSSRApp, defineComponent, h, useSSRContext } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { PageData } from './client/data'
import { isIslandId } from './compiler'
import { liveConfig } from './dev'
import { liveScript } from './live-client'
import { componentStyles } from './loader'
import { serialize } from './serialize'

/** What one render collects (Vue's SSR context): composables and `<Assets>` read it. */
export type RenderState = {
  app: Application
  http?: HttpContext
  /** The page's locale: the request's, or the one asked for. */
  locale: string
  /** Components that rendered (their CSS goes into the page). */
  modules: Set<string>
  /** Islands on the page. */
  islands: Set<string>
  /** Translation namespaces the page's islands declared (`defineOptions({ lang })`). */
  lang: Set<string>
  /** Packages whose browser script the page needs (`useRuntime()`). */
  runtimes: Set<string>
  /** Render islands as plain HTML (standalone files, mail). */
  static?: boolean
  dev: boolean
  /** What `Views.share()` gave for this page. */
  shared: Record<string, unknown>
}

export const renderState = (): RenderState | undefined => useSSRContext<RenderState>()

/**
 * The server side of `<X hydrate="…">` (the compiler rewrites the tag to this). Renders the component with the
 * *serialized* props, exactly what the browser will get, and as **its own app** (sharing the page's render state):
 * in the browser each island is a separate app, so ids from `useId()` and the provide/inject tree match and the island
 * hydrates without mismatches. `hydrate="none"` and static renders produce the component's HTML inline.
 */
export const TsootrIsland = defineComponent({
  name: 'TsootrIsland',
  inheritAttrs: false,
  props: {
    islandComponent: { type: [Object, Function], required: true },
    islandHydrate: { type: String, default: 'load' },
    ssr: { type: Boolean, default: true },
  },
  async setup(props, { attrs, slots }) {
    const state = renderState()
    const component = props.islandComponent as Component & { __tsootrId?: string; lang?: string[] }
    const id = component.__tsootrId
    if (!id) throw new Error('hydrate="…" was used on a component that is not a .vue file compiled by @tsootr/vue')
    if (!isIslandId(id))
      throw new Error(`${id}: only components (modules/*/components, ui/components) can be islands (RFC 0012 §1)`)
    const warn = state?.dev
      ? (problem: string) => state.app.resolve(Logger).warn('vue.island_props', { island: id, problem })
      : undefined
    const data = serialize({ ...attrs }, warn)
    if (props.islandHydrate === 'none' || state?.static) return () => h(component, data)
    state?.islands.add(id)
    for (const ns of component.lang ?? []) state?.lang.add(ns)
    // RFC 0012 §3
    const marker = {
      'data-island': id,
      'data-hydrate': props.islandHydrate,
      'data-props': JSON.stringify(data),
      ...(props.ssr ? {} : { 'data-ssr': 'false' }),
    }
    if (!props.ssr) return () => h('tsootr-island', marker, [slots.fallback?.() ?? null])
    const island = createSSRApp(component, data)
    island.component('TsootrIsland', TsootrIsland)
    const html = await renderToString(island, state ?? {})
    return () => h('tsootr-island', { ...marker, innerHTML: html })
  },
})

/** `<Assets entry="client" />` in the layout's `<head>`: CSS, the CSRF meta tag, and JS only if the page has islands. */
export const Assets = defineComponent({
  // biome-ignore lint/style/useVueMultiWordComponentNames: the name the docs use
  name: 'Assets',
  props: { entry: { type: String, default: 'client' } },
  setup(props) {
    return () => h(Comment, `tsootr-assets:${props.entry}`)
  },
})

/** `public/build/manifest.json` (RFC 0012 §6), written by `tsootr build` and `tsootr dev`. */
export type AssetManifest = {
  entries: Record<string, { js?: string; css?: string[] }>
  islands: Record<string, string>
  /** The browser scripts of Vue packages (`tsootr.runtime` in their package.json), by package name. */
  runtimes?: Record<string, string>
}

let manifestCache: { path: string; mtime: number; value: AssetManifest } | undefined
/** `public/build/manifest.json` (re-read when it changes); undefined before a build. */
export function readManifest(root: string): AssetManifest | undefined {
  const path = join(root, 'public/build/manifest.json')
  if (!existsSync(path)) return undefined
  const mtime = Bun.file(path).lastModified
  if (manifestCache?.path !== path || manifestCache.mtime !== mtime)
    manifestCache = { path, mtime, value: JSON.parse(readFileSync(path, 'utf8')) }
  return manifestCache.value
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** ` nonce="…"` when a CSP middleware gave this request a nonce. */
const nonceAttr = (state: RenderState) => (state.http?.nonce ? ` nonce="${escapeAttr(state.http.nonce)}"` : '')

/**
 * The CSS of the components the page rendered: one `<style data-tsootr>`, or under `tsootr dev` one per component
 * (`data-tsootr="<id>"`) so a change replaces just that one.
 */
function componentCss(state: RenderState): string {
  const ids = [...state.modules].filter((m) => componentStyles.get(m))
  if (!ids.length) return ''
  const nonce = nonceAttr(state)
  if (!liveConfig()) return `<style data-tsootr${nonce}>${ids.map((m) => componentStyles.get(m)).join('\n')}</style>`
  return ids.map((m) => `<style data-tsootr="${escapeAttr(m)}"${nonce}>${componentStyles.get(m)}</style>`).join('')
}

/** Under `tsootr dev`: the live-reload and HMR client, told which components the page rendered. */
function devClient(state: RenderState): string {
  const live = liveConfig()
  return live ? liveScript({ ...live, modules: [...state.modules], nonce: state.http?.nonce }) : ''
}

/** What islands need in the browser (RFC 0012 §5): locale, their translation namespaces, named routes, chunk URLs. */
function pageData(state: RenderState, manifest: AssetManifest): PageData {
  const { app } = state
  const translator = app.resolve(Translator)
  const messages: Record<string, string> = {}
  for (const ns of state.lang) Object.assign(messages, translator.messagesFor(ns, state.locale))
  const allowed = app.config<string[] | undefined>('vue.routes')
  const routes: PageData['routes'] = {}
  if (app.has(Router))
    for (const r of app.resolve(Router).routes) {
      if (!r.name || (allowed && !allowed.some((p) => r.name === p || r.name?.startsWith(`${p}.`)))) continue
      routes[r.name] = r.domain ? { path: r.path, domain: r.domain } : { path: r.path }
    }
  const islands: Record<string, string> = {}
  for (const id of state.islands) if (manifest.islands[id]) islands[id] = manifest.islands[id] as string
  const appUrl = app.config<string | undefined>('app.url')
  return {
    locale: state.locale,
    chain: translator.chain(state.locale),
    messages,
    routes,
    ...(appUrl ? { app_url: appUrl } : {}),
    timezone: app.config<string | undefined>('app.timezone') ?? 'UTC',
    islands,
    ...(Object.keys(state.shared).length ? { shared: state.shared } : {}),
  }
}

/** What `<Assets>` becomes once the whole page has rendered (only then is it known which islands it has). */
function assetsHtml(entry: string, state: RenderState): string {
  const manifest = readManifest(state.app.rootDir)
  const out: string[] = []
  const token = state.http?.session.available ? state.http.session.token() : undefined
  if (token) out.push(`<meta name="csrf-token" content="${escapeAttr(token)}">`)
  const assets = manifest?.entries[entry]
  const nonce = nonceAttr(state)
  for (const css of assets?.css ?? []) out.push(`<link rel="stylesheet" href="${escapeAttr(css)}">`)
  out.push(componentCss(state))
  if (state.islands.size) {
    out.push(`<style${nonce}>tsootr-island{display:contents}</style>`)
    if (assets?.js) {
      const data = pageData(state, manifest as AssetManifest)
      // RFC 0012 §5: `<` written as \u003c, so the JSON cannot close the script
      out.push(
        `<script type="application/json" id="tsootr-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`,
      )
      for (const island of state.islands) {
        const chunk = manifest?.islands[island]
        if (chunk) out.push(`<link rel="modulepreload" href="${escapeAttr(chunk)}">`)
      }
      out.push(`<script type="module" src="${escapeAttr(assets.js)}"${nonce}></script>`)
    } else if (state.dev) {
      out.push(
        `<!-- tsootr: this page has islands but public/build/manifest.json has no "${entry}" entry: run tsootr dev or tsootr build -->`,
      )
    }
  }
  for (const name of state.runtimes) {
    const src = manifest?.runtimes?.[name]
    if (src) out.push(`<script type="module" src="${escapeAttr(src)}"${nonce}></script>`)
    else if (state.dev)
      out.push(
        `<!-- tsootr: ${name} needs its runtime script but the manifest has none: run tsootr dev or tsootr build -->`,
      )
  }
  out.push(devClient(state))
  return out.join('')
}

/** Init of a page response: `view(Page, props, { status: 404 })`. */
export type ViewInit = { status?: number; headers?: Record<string, string> }

export type RenderOptions = {
  /** The request the page answers: the session (CSRF, errors, old input), the locale, the CSP nonce. */
  http?: HttpContext
  /** Islands as plain HTML (standalone files). */
  static?: boolean
  /** The locale without a request (default: the app's default locale). */
  locale?: string
}

/** Computes one value shared with every page (`views.share('flags', (ctx) => …)`). */
export type Sharer = (ctx: HttpContext | undefined) => unknown

/** Told of every page a response renders (the test kit's `assertView`). */
export type RenderListener = (page: Component, props: Record<string, unknown>, ctx: HttpContext) => void

/**
 * Renders Vue pages (RFC 0012). Bound by `VueProvider`; handlers return `view(Page, props)`, which uses it, and other
 * code (a PDF service, `tsootr build --static`) calls it directly:
 *
 * ```ts
 * const { html } = await ctx.get(Views).render(InvoicePage, { invoice })
 * ```
 */
export class Views {
  private readonly sharers = new Map<string, Sharer>()
  private readonly listeners = new Set<RenderListener>()

  constructor(private readonly app: Application) {}

  /**
   * Data for every page, computed once per render: server components read it with `sharedData(key)` (or
   * `useRequest().shared`), and islands get it in the page data. Keep it small and never put secrets in it: islands
   * send it to the browser. Returns a function that removes it.
   */
  share(key: string, fn: Sharer): () => void {
    this.sharers.set(key, fn)
    return () => {
      if (this.sharers.get(key) === fn) this.sharers.delete(key)
    }
  }

  /** Be told of every page `view()` renders. Returns an unsubscribe function. */
  onRender(listener: RenderListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Render a page component to a full HTML document (or a fragment, when it has no `<html>`). */
  async render(
    page: Component,
    props: Record<string, unknown> = {},
    options: RenderOptions = {},
  ): Promise<{ html: string; state: RenderState }> {
    const { http } = options
    const shared: Record<string, unknown> = {}
    for (const [key, fn] of this.sharers) shared[key] = await fn(http)
    const state: RenderState = {
      app: this.app,
      http,
      locale: http?.locale ?? options.locale ?? this.app.resolve(Translator).defaultLocale,
      modules: new Set(),
      islands: new Set(),
      runtimes: new Set(),
      lang: new Set(),
      static: options.static,
      dev: this.app.config('app.env') !== 'production',
      shared,
    }
    const vue = createSSRApp(page, props)
    vue.component('TsootrIsland', TsootrIsland)
    vue.component('Assets', Assets)
    let html = await renderToString(vue, state)
    let placed = false
    html = html.replace(/<!--tsootr-assets:([\w-]+)-->/g, (_m, entry: string) => {
      placed = true
      return assetsHtml(entry, state)
    })
    // a page without <Assets> still gets its component CSS (and the dev client)
    if (!placed) {
      const head = componentCss(state)
      if (head) html = html.includes('</head>') ? html.replace('</head>', `${head}</head>`) : `${head}${html}`
      const client = devClient(state)
      if (client) html = html.includes('</body>') ? html.replace('</body>', `${client}</body>`) : `${html}${client}`
    }
    return { html: /^\s*<html[\s>]/i.test(html) ? `<!doctype html>${html}` : html, state }
  }

  /** A page as the response to `ctx`. */
  async respond(page: Component, props: Record<string, unknown>, init: ViewInit, ctx: HttpContext): Promise<Response> {
    for (const listener of this.listeners) listener(page, props, ctx)
    const { html } = await this.render(page, props, { http: ctx })
    const headers = new Headers(init.headers)
    if (!headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8')
    return new Response(html, { status: init.status ?? 200, headers })
  }

  /**
   * One self-contained HTML file (an offline pack, an archive): islands rendered as plain HTML, no scripts, the page's
   * CSS inlined, and `/`-rooted images from `public/` inlined as data URIs.
   */
  async standalone(page: Component, props: Record<string, unknown> = {}, options: { locale?: string } = {}) {
    const { html } = await this.render(page, props, { static: true, locale: options.locale })
    const publicDir = join(this.app.rootDir, 'public')
    return html
      .replace(/<meta name="csrf-token"[^>]*>/g, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<link rel="modulepreload"[^>]*>/g, '')
      .replace(/<link rel="stylesheet" href="(\/[^"]+)">/g, (m, href: string) => {
        const file = join(publicDir, href)
        return existsSync(file) ? `<style>${readFileSync(file, 'utf8')}</style>` : m
      })
      .replace(/(<img\b[^>]*\bsrc=")(\/[^"]+)(")/g, (m, a: string, src: string, b: string) => {
        const file = join(publicDir, src)
        if (!existsSync(file)) return m
        const type = Bun.file(file).type.split(';')[0]
        return `${a}data:${type};base64,${readFileSync(file).toString('base64')}${b}`
      })
  }
}

/** A page returned by a handler; rendered by the app's `Views` with the request's context. */
export class ViewResponse implements Responsable {
  constructor(
    readonly page: Component,
    readonly props: Record<string, unknown>,
    readonly init: ViewInit = {},
  ) {}

  toResponse(ctx: HttpContext): Promise<Response> {
    return ctx.get(Views).respond(this.page, this.props, this.init, ctx)
  }
}

/** Props of a page component, for `view()` type checking. */
type PropsOf<C> = C extends new (
  ...args: never[]
) => { $props: infer P }
  ? Omit<P, `on${string}` | 'key' | 'ref' | 'class' | 'style'>
  : Record<string, unknown>

/**
 * Answer with a page, from a handler: `return view(ShowBooking, { booking })`. A response value like `json()`:
 * nothing renders until the kernel sends it, with the request's own context. Props are typed from the page.
 */
export function view<C extends Component>(
  page: C,
  props: PropsOf<C> | Record<string, unknown> = {},
  init?: ViewInit,
): ViewResponse {
  return new ViewResponse(page, props as Record<string, unknown>, init)
}
