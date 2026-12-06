import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { Application } from '@tsootr/core'
import { Translator } from '@tsootr/core'
import { redirect } from '@tsootr/http'
import { session } from '@tsootr/http/middleware'
import { v } from '@tsootr/validation'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { serialize, Views, view } from '../src'
import { liveScript } from '../src/live-client'
import { FIXTURE, load, vueApp } from './support'

let app: Application | undefined
/** The fixture app's `Views`, outside a request. */
const views = () => (app as Application).resolve(Views)
afterEach(async () => {
  await app?.shutdown()
  app = undefined
  rmSync(`${FIXTURE}/public/build`, { recursive: true, force: true })
})
const days = [
  { id: 'd1', title: 'Tana', date: new Date('2027-05-14T08:00:00Z'), priceMinor: 12000n },
  { id: 'd2', title: 'Isalo', date: new Date('2027-05-15T08:00:00Z'), priceMinor: 9000n },
]

describe('server rendering (RFC 0012)', () => {
  test('a page with a layout: doctype, translations, static components, one island with serialized props', async () => {
    const h = await vueApp()
    app = h.app
    h.app
      .resolve(Translator)
      .add('fr', { days: { title: 'Itinéraire', count: '{count, plural, one {# jour} other {# jours}}' } })
    const { html, state } = await views().render(await load('views/itinerary'), { days })
    expect(html.startsWith('<!doctype html><html lang="en">')).toBe(true)
    expect(html).toContain('<h1>Itinerary · 2 days</h1>')
    // two static day cards (no marker) + one island
    expect(html.match(/class="day-card"/g)?.length).toBe(3)
    expect([...state.islands]).toEqual(['trips/day-card'])
    const marker = /<tsootr-island data-island="trips\/day-card" data-hydrate="visible" data-props="([^"]+)">/.exec(
      html,
    )
    expect(JSON.parse((marker?.[1] ?? '').replace(/&quot;/g, '"'))).toEqual({
      day: { id: 'd1', title: 'Tana', date: '2027-05-14T08:00:00.000Z', priceMinor: '12000' },
    })
    // the island's HTML is rendered from the serialized props, as the browser will
    expect(html).toMatch(
      /<tsootr-island[^>]*><li class="day-card" data-v-\w+><strong data-v-\w+>Tana<\/strong> <time data-v-\w+>2027-05-14T08:00:00.000Z<\/time>/,
    )
    // hydrate="none": plain HTML; :ssr="false" not rendered here (withMap false)
    expect(html).toContain('<div class="map">map 1,2</div>')
    expect(html).not.toContain('data-island="trips/map-widget"')
    // CSS of rendered components, scoped, in the head; no script without a build
    expect(html).toMatch(/<style data-tsootr>[^<]*\.day-card\[data-v-/)
    expect(html).not.toContain('<script')
  })

  test(':ssr="false" renders the #fallback inside the island marker', async () => {
    const h = await vueApp()
    app = h.app
    const { html } = await views().render(await load('views/itinerary'), { days, withMap: true })
    expect(html).toMatch(
      /<tsootr-island data-island="trips\/map-widget" data-hydrate="load" data-props="[^"]+" data-ssr="false"><!--\[--><p class="loading">Loading map…<\/p><!--\]--><\/tsootr-island>/,
    )
  })

  test('<Assets> with a build manifest: entry CSS, island chunks preloaded, the client script only with islands', async () => {
    const h = await vueApp()
    app = h.app
    mkdirSync(`${FIXTURE}/public/build`, { recursive: true })
    writeFileSync(
      `${FIXTURE}/public/build/manifest.json`,
      JSON.stringify({
        entries: { client: { js: '/build/client-ab12.js', css: ['/build/client-cd34.css'] } },
        islands: { 'trips/day-card': '/build/day-card-ef56.js' },
      }),
    )
    const withIslands = (await views().render(await load('views/itinerary'), { days })).html
    expect(withIslands).toContain('<link rel="stylesheet" href="/build/client-cd34.css">')
    expect(withIslands).toContain('<link rel="modulepreload" href="/build/day-card-ef56.js">')
    expect(withIslands).toContain('<script type="module" src="/build/client-ab12.js"></script>')
    const without = (await views().render(await load('views/itinerary'), { days: [] })).html
    expect(without).toContain('/build/client-cd34.css') // CSS always
    expect(without).not.toContain('<script') // no islands → no JS
  })

  test('components from a package: islands with pkg: ids, and the runtime script only where a component asked for it', async () => {
    const h = await vueApp()
    app = h.app
    mkdirSync(`${FIXTURE}/public/build`, { recursive: true })
    writeFileSync(
      `${FIXTURE}/public/build/manifest.json`,
      JSON.stringify({
        entries: { client: { js: '/build/client-ab12.js', css: [] } },
        islands: { 'pkg:@acme/ui/src/toggle': '/build/toggle-ef56.js' },
        runtimes: { '@acme/ui': '/build/runtime-acme-0a1b.js' },
      }),
    )
    const { html, state } = await views().render(await load('views/package-page'))
    expect(html).toMatch(/<div class="menu" data-acme-menu>(<!--\[-->)?<a href="\/a">A<\/a>/) // slot content, server side
    expect(html).toContain('data-island="pkg:@acme/ui/src/toggle"')
    expect(html).toMatch(/<button class="toggle" type="button" aria-pressed="true" data-v-[a-z0-9]+>on<\/button>/)
    expect(html).toMatch(/\.toggle\[data-v-[a-z0-9]+\]\s*\{\s*border-radius: 999px/) // its scoped CSS
    expect(html).toContain('<link rel="modulepreload" href="/build/toggle-ef56.js">')
    expect(html.match(/runtime-acme-0a1b\.js/g)).toHaveLength(1)
    expect([...state.runtimes]).toEqual(['@acme/ui'])
    // a page without such a component gets no runtime script
    expect((await views().render(await load('views/itinerary'), { days })).html).not.toContain('runtime-acme')
    // nor a self-contained file
    expect(await views().standalone(await load('views/package-page'))).not.toContain('<script')
  })

  test('an island renders as its own app, as in the browser: useId() and inject() match what hydration sees', async () => {
    const h = await vueApp()
    app = h.app
    const { html } = await views().render(await load('views/ids-page'))
    const inner = /<tsootr-island data-island="trips\/with-id"[^>]*>([\s\S]*?)<\/tsootr-island>/.exec(html)?.[1]
    const WithId = await load('components/with-id')
    const alone = await renderToString(createSSRApp(WithId, { label: 'Island' }))
    expect(inner).toBe(alone)
    expect(inner).toContain('data-from-page="none"')
    // the same component rendered statically is part of the page: the page's provide reaches it
    expect(html).toContain('data-from-page="from the page"')
  })

  test('Views.share: server components read it; islands get it in tsootr-data; pages without islands carry no data', async () => {
    const h = await vueApp()
    app = h.app
    const stop = views().share('account', async (ctx) => ({ plan: 'pro', request: ctx !== undefined }))
    try {
      expect((await views().render(await load('views/shared'))).html).toContain('<p class="shared">pro (account)</p>')
      mkdirSync(`${FIXTURE}/public/build`, { recursive: true })
      writeFileSync(
        `${FIXTURE}/public/build/manifest.json`,
        JSON.stringify({
          entries: { client: { js: '/build/c.js' } },
          islands: { 'trips/day-card': '/build/d.js' },
        }),
      )
      const withIslands = (await views().render(await load('views/itinerary'), { days })).html
      const data = JSON.parse(
        /<script type="application\/json" id="tsootr-data">(.*?)<\/script>/.exec(withIslands)?.[1] ?? '{}',
      )
      expect(data.shared).toEqual({ account: { plan: 'pro', request: false } })
      // islands show instants in the app's time zone, as the server rendered them
      expect(data.timezone).toBe('UTC')
      expect((await views().render(await load('views/itinerary'), { days: [] })).html).not.toContain('tsootr-data')
    } finally {
      stop()
    }
    expect((await views().render(await load('views/shared'))).html).toContain('<p class="shared"> ()</p>')
  })

  test('with a CSP nonce (ctx.nonce, from csp() in @tsootr/security), <Assets> puts it on its scripts and styles', async () => {
    const Itinerary = await load('views/itinerary')
    const h = await vueApp((r) => {
      r.group({ middleware: [(ctx, next) => Object.assign(ctx, { nonce: 'n0nce+/=' }) && next()] }, (r) =>
        r.get('/itinerary', () => view(Itinerary, { days })),
      )
    })
    app = h.app
    mkdirSync(`${FIXTURE}/public/build`, { recursive: true })
    writeFileSync(
      `${FIXTURE}/public/build/manifest.json`,
      JSON.stringify({ entries: { client: { js: '/build/client-ab12.js' } }, islands: {} }),
    )
    const html = await (await h.call('/itinerary')).text()
    expect(html).toContain('<script type="module" src="/build/client-ab12.js" nonce="n0nce+/="></script>')
    expect(html).toContain('<style nonce="n0nce+/=">tsootr-island{display:contents}</style>')
    expect(html).toMatch(/<style data-tsootr nonce="n0nce\+\/=">/)
    expect(html).not.toMatch(/<(script|style)(?![^>]*nonce=)(?![^>]*application\/json)[^>]*>/)
    expect(liveScript({ url: '/__tsootr/live', hmr: true, modules: [], nonce: 'n0nce+/="x' })).toStartWith(
      '<script type="module" nonce="n0nce+/=x">',
    )
  })

  test('a page without layout or <Assets> still gets its CSS', async () => {
    const h = await vueApp()
    app = h.app
    const { html } = await views().render(await load('views/plain'))
    expect(html).toBe(
      '<style data-tsootr>\n.plain { margin: 0;\n}\n</style><p class="plain">No layout, no islands.</p>',
    )
  })

  test('renderStandalone: one file, no scripts, CSS and images inlined, islands as plain HTML', async () => {
    const h = await vueApp()
    app = h.app
    mkdirSync(`${FIXTURE}/public/build`, { recursive: true })
    writeFileSync(`${FIXTURE}/public/build/client.css`, 'body{font-family:serif}')
    writeFileSync(
      `${FIXTURE}/public/build/manifest.json`,
      JSON.stringify({ entries: { client: { js: '/build/c.js', css: ['/build/client.css'] } }, islands: {} }),
    )
    const html = await views().standalone(await load('views/itinerary'), { days })
    expect(html).not.toContain('<script')
    expect(html).not.toContain('tsootr-island')
    expect(html).toContain('<style>body{font-family:serif}</style>')
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="')
  })
})

describe('view() in a request', () => {
  const LoginValidator = v.object({ email: v.string().email() })

  test('useRequest: CSRF token, errors and old input after a failed form post, flash; status and headers', async () => {
    const Login = await load('views/login')
    const h = await vueApp((r) => {
      r.group({ middleware: [session()] }, (r) => {
        r.get('/login', () => view(Login, {}, { headers: { 'x-page': 'login' } }))
        r.post('/login', async ({ request }) => {
          await request.validate(LoginValidator)
          return redirect().to('/login').with('success', 'Welcome')
        })
        r.get('/missing', () => view(Login, {}, { status: 404 }))
      })
    })
    app = h.app
    const first = await h.call('/login')
    expect([first.status, first.headers.get('content-type'), first.headers.get('x-page')]).toEqual([
      200,
      'text/html; charset=utf-8',
      'login',
    ])
    const cookie = first.headers.getSetCookie()[0]?.split(';')[0] ?? ''
    const page = await first.text()
    const token = /name="_token" value="([^"]+)"/.exec(page)?.[1]
    expect(page).toContain(`<meta name="csrf-token" content="${token}">`)

    const post = await h.call('/login', {
      method: 'POST',
      headers: { cookie, referer: 'https://example.test/login', 'content-type': 'application/x-www-form-urlencoded' },
      body: `_token=${token}&email=nope`,
    })
    expect(post.status).toBe(303)
    const again = await (await h.call('/login', { headers: { cookie } })).text()
    expect(again).toContain('<input name="email" value="nope">')
    expect(again).toMatch(/<p class="error">.+email.+<\/p>/i)
    expect((await h.call('/missing', { headers: { cookie } })).status).toBe(404)
  })

  test('locale from the route; alternates for each locale', async () => {
    const Itinerary = await load('views/itinerary')
    const h = await vueApp((r) => {
      r.get('/:locale/itinerary', () => view(Itinerary, { days })).name('itinerary')
    })
    app = h.app
    const { locale } = await import('@tsootr/http/middleware')
    h.app
      .resolve(Translator)
      .add('fr', { days: { title: 'Itinéraire', count: '{count, plural, one {# jour} other {# jours}}' } })
    const h2 = await vueApp((r) => {
      r.get('/:locale/itinerary', () => view(Itinerary, { days }))
        .name('itinerary')
        .middleware(locale())
    })
    await h.app.shutdown()
    app = h2.app
    h2.app
      .resolve(Translator)
      .add('fr', { days: { title: 'Itinéraire', count: '{count, plural, one {# jour} other {# jours}}' } })
    const html = await (await h2.call('/fr/itinerary?ref=x')).text()
    expect(html).toContain('<html lang="fr">')
    expect(html).toContain('<h1>Itinéraire · 2 jours</h1>')
    expect(html).toContain('<link rel="alternate" hreflang="en" href="https://example.test/en/itinerary?ref=x">')
    expect(html).toContain('<link rel="alternate" hreflang="fr" href="https://example.test/fr/itinerary?ref=x">')
  })
})

describe('serialize()', () => {
  test('bigint and Date as JSON delivers them; problems reported', () => {
    expect(serialize({ a: 1n, d: new Date('2027-01-01T00:00:00Z'), n: null })).toEqual({
      a: '1',
      d: '2027-01-01T00:00:00.000Z',
      n: null,
    })
    const problems: string[] = []
    class Thing {
      x = 1
    }
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    serialize({ f: () => 1, t: new Thing() }, (p) => problems.push(p))
    expect(problems).toEqual(['f is a function (dropped)', 't is a Thing instance (only its fields reach the browser)'])
    expect(() => serialize(cyclic, (p) => problems.push(p))).toThrow()
    expect(problems.at(-1)).toBe('self is circular')
  })
})
