# @tsootr/vue

Views and islands ([RFC 0012](../../../spec/rfcs/0012-views-islands.md)). Pages, layouts and components are Vue
single-file components **rendered on the server** to plain HTML. A component becomes an **island**, hydrated in the
browser on its own, where you use it with `hydrate`. A page with no island ships no JavaScript.

```
handler ── view(Page, props) ──► the page renders on the server (never hydrated)
                                  └── <TripForm hydrate="visible" …/> → HTML + props JSON + island marker
browser ──────────────────────► the client bundle mounts each island when its condition is met
```

## Setup

```bash
bun add @tsootr/vue vue
bun add -d sass          # for <style lang="scss"> and .scss files
```

List `VueProvider` in `main.ts` (after `HttpProvider`, which it depends on), and add `"types": ["bun",
"@tsootr/vue/shim"]` and `"paths": { "@/*": ["./*"] }` to `tsconfig.json`.

## Where things live

```
modules/bookings/
  views/show.vue          # pages: rendered on the server only, never hydrated
  components/trip-form.vue  # static where used, an island where used with hydrate
ui/
  layouts/default.vue     # page shells
  components/site-header.vue
  errors/404.vue          # error pages: <status>.vue, 4xx.vue, 5xx.vue
  styles/app.scss
  client.ts               # the browser entry: mountIslands()
```

`@/` resolves to the app root in `.vue` files, SCSS and client code: `import Layout from '@/ui/layouts/default.vue'`.
Island ids are `<module>/<path>` (`bookings/trip-form`) and `ui/<path>`; only components can be islands.

## A page

```vue
<!-- modules/bookings/views/show.vue -->
<script setup lang="ts">
import { useT, route } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import TripForm from '../components/trip-form.vue'
import type { Booking } from '../tables'

defineProps<{ booking: Booking }>()
const { t } = useT()
</script>

<template>
  <Layout :title="t('bookings.title')">
    <h1>{{ booking.ref }}</h1>
    <TripForm :booking-id="booking.id" hydrate="visible" />   <!-- an island -->
    <a :href="route('bookings.index')">{{ t('bookings.back') }}</a>
  </Layout>
</template>
```

```ts
// modules/bookings/handlers.ts
import { view } from '@tsootr/vue'
import ShowBooking from './views/show.vue'

export async function showBooking(ctx: HttpContext) {
  return view(ShowBooking, { booking: await ctx.get(Bookings).findOrFail(ctx.params.id) })
}
```

`view()` returns a response value, like `json()`: the page renders when the kernel sends it, with the request's own
context (session, locale, CSP nonce). `view(Page, props, { status: 404, headers })`.

**Page files.** `r.pages('docs')` in a module's routes turns the page files of `modules/<module>/views/docs` into GET
routes: `index.vue` → `/`, `guides/[slug].vue` → `/guides/:slug`, `files/[...path].vue` → `/files/*path`, `(group)/`
folders add nothing to the URL, `_name` files are not pages. A page's optional `load(ctx)` export returns its props,
a response (a redirect), or throws `NotFoundError`. An explicit route for the same path wins.

## Islands

| `hydrate` | Hydrates |
|---|---|
| `load` | as soon as the page loads |
| `idle` | when the browser is idle, at the latest after 2 s |
| `visible` | when it scrolls into view |
| `media:(max-width: 48rem)` | when the media query matches |
| `none` | never: plain HTML |

`:ssr="false"` skips server rendering and shows the component's `#fallback` slot until it mounts (a map).

- **Props only, no slots** (slot content would be lost on hydration: a compile error).
- **Props are JSON**: `bigint` and `Date` become strings. Type an island's props with `Serialized<T>`, per prop, and
  pass rows through `serialize(row)`. Functions and class instances are reported in development.
- **Translations** an island needs in the browser: `defineOptions({ lang: ['bookings'] })`.
- **Each island is its own Vue app**: share state with `defineStore()`, not provide/inject.
- Don't put an island directly in `<table>`, `<tbody>` or `<tr>`: make the whole table the island.

## Forms

Plain HTML forms work without JavaScript: a validation error redirects back with errors and old input, which
`useRequest()` exposes along with `csrfToken`, `flash`, `user` and `locale`. In an island, `useForm()` submits the same
form without a reload: JSON with the CSRF token, `422` errors mapped to fields, a server `redirect()` followed, live
validation with the route's schema (RFC 0012 §7). The same handler serves both.

```ts
const form = useForm({ groupSize: 2 }, { onSuccess: () => form.reset() })
// <form :action="route('bookings.store')" method="post" @submit.prevent="form.submit">
```

## Rendering without a request

```ts
const views = ctx.get(Views)
const { html } = await views.render(InvoicePage, { invoice }, { locale: 'fr' })  // a full document
const file = await views.standalone(TripPack, props)  // one self-contained file: no scripts, CSS and images inlined
views.share('support', (ctx) => ({ chatOpen: true }))  // data for every page (islands get it too: no secrets)
views.onRender((page, props, ctx) => …)                 // told of every page view() renders
```

## Assets and commands

| | |
|---|---|
| `tsootr build` | Minified, hashed assets in `public/build/` and `manifest.json` (RFC 0012 §6). One chunk per island; Vue is shared |
| `tsootr build --static [--out dist]` | Also renders the pages to files, for a static host (RFC 0012 §8). It starts from the GET routes without parameters (a group with `static: false` is left out) and `vue.static.paths`, follows the internal links, copies `public/`, and writes `404.html`. A broken internal link fails the build |
| `tsootr dev` | Builds at start and on change; open pages update over SSE (`/__tsootr/live`): islands hot-update with their state kept, styles swap, server templates re-render. Only for the processes with a `port` |
| `tsootr typecheck` | `tsc`, then vue-tsc over templates, props and `view(Page, props)` |
| `tsootr make:view <module> <name>`, `make:component <module\|ui> <name>` | Generators |

Config section `vue`: `entries` (default `{ client: 'ui/client.ts' }`), `tailwind` (adds `bun-plugin-tailwind`),
`routes` (name prefixes of the routes sent to islands; default all named routes).

vue-tsc does not run on TypeScript 7 yet, so `tsootr typecheck` installs it once, with TypeScript 5.9, in
`~/.cache/tsootr/` and runs it from there. The app keeps TypeScript 7.

## Components from packages

A package lists its components under `tsootr` in its `package.json` (`components`: export name → `.vue` file,
`runtime`: a browser script for pages whose components call `useRuntime()`, `views`: its own views). Its islands
have ids `pkg:<package>/<path>`.
