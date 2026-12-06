import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { TsootrError } from '@tsootr/core'
import { type HttpContext, isResponsable, type PageSet, type RouteDef } from '@tsootr/http'
import type { Component } from 'vue'
import { ViewResponse } from './render'

// RFC 0002 rule 4 asks for explicit discovery: page folders are listed by `r.pages()` in a routes file, and only their
// files are read, when the kernel compiles the routes.

/**
 * What a page's `load()` receives: the request's context, with its route parameters, typed by name:
 * `load({ params }: PageContext<'slug'>)` → `params.slug: string`.
 */
export type PageContext<P extends string = string> = Omit<HttpContext, 'params'> & {
  readonly params: Readonly<Record<P, string>>
}

/** A page's optional `load(ctx)` export: props, a Response (a redirect…), or nothing. Throw a `NotFoundError` for 404. */
export type PageLoader = (ctx: PageContext) => unknown

type PageModule = { default: Component; load?: PageLoader }

/** One page file and the route it becomes. */
export type PageFile = { file: string; path: string; name: string }

const isGroup = (part: string) => /^\(.+\)$/.test(part)
const ignored = (part: string) => part.startsWith('_') || part.startsWith('.')

/** A path segment from a file or folder name: `[slug]` → `:slug`, `[...path]` → `*path`, the rest as it is. */
function segment(part: string): { url: string; name: string } {
  const catchAll = /^\[\.\.\.([A-Za-z_][\w]*)\]$/.exec(part)
  if (catchAll) return { url: `*${catchAll[1]}`, name: catchAll[1] as string }
  const param = /^\[([A-Za-z_][\w]*)\]$/.exec(part)
  if (param) return { url: `:${param[1]}`, name: param[1] as string }
  if (/[[\]]/.test(part))
    throw new TsootrError('http.pages_bad_name', `"${part}": use [name] for a parameter, [...name] for a catch-all`)
  return { url: part, name: part }
}

/**
 * The page files of a folder and their routes: `index.vue` → the folder's path, `about.vue` → `/about`,
 * `[slug].vue` → `/:slug`, `[...path].vue` → `/*path`; `(group)` folders add nothing to the URL; `_name` files and
 * folders are not pages. Paths are relative to the folder; names are dot-separated (`guides.slug`, `index`).
 */
export function scanPages(dir: string): PageFile[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory())
    throw new TsootrError('http.pages_dir_missing', `r.pages(): no folder ${dir}`)
  const out: PageFile[] = []
  const walk = (folder: string, url: string[], name: string[]) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ignored(entry.name)) continue
      const full = join(folder, entry.name)
      if (entry.isDirectory()) {
        if (isGroup(entry.name)) walk(full, url, name)
        else {
          const s = segment(entry.name)
          walk(full, [...url, s.url], [...name, s.name])
        }
        continue
      }
      if (!entry.name.endsWith('.vue')) continue
      const base = entry.name.slice(0, -4)
      if (base === 'index') out.push({ file: full, path: `/${url.join('/')}`, name: [...name, 'index'].join('.') })
      else {
        const s = segment(base)
        out.push({ file: full, path: `/${[...url, s.url].join('/')}`, name: [...name, s.name].join('.') })
      }
    }
  }
  walk(dir, [], [])
  return out
}

const join2 = (a: string, b: string) => {
  const path = `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`.replace(/\/+$/, '')
  return path === '' ? '/' : path.startsWith('/') ? path : `/${path}`
}

/** Only the props the page declares: route params and `load()` data never leak into HTML attributes. */
function declaredProps(page: Component, values: Record<string, unknown>): Record<string, unknown> {
  const declared = (page as { props?: Record<string, unknown> | string[] }).props
  if (!declared) return {}
  const keys = Array.isArray(declared) ? declared : Object.keys(declared)
  return Object.fromEntries(keys.filter((k) => k in values).map((k) => [k, values[k]]))
}

/** Render a page file: its `load()` (when it has one), then the page with the props it declares. */
async function renderPageFile(file: string, ctx: HttpContext): Promise<unknown> {
  const mod = (await import(file)) as PageModule
  const values: Record<string, unknown> = { ...ctx.params }
  if (typeof mod.load === 'function') {
    const loaded = await mod.load(ctx as PageContext)
    if (loaded instanceof Response || isResponsable(loaded)) return loaded
    if (loaded && typeof loaded === 'object') Object.assign(values, loaded)
  }
  return new ViewResponse(mod.default, declaredProps(mod.default, values))
}

/**
 * The routes of a page set (`r.pages()`; set as the Router's resolver): its folder is `modules/<module>/views/<dir>`
 * for a module's routes, `<dir>` under the app root otherwise.
 */
export function pageRoutes(root: string, set: PageSet): RouteDef[] {
  const views = set.module ? join(root, 'modules', set.module, 'views') : root
  return scanPages(join(views, set.dir)).map((page) => {
    const action = (ctx: HttpContext) => renderPageFile(page.file, ctx)
    return {
      method: 'GET',
      path: join2(set.prefix, page.path),
      domain: set.domain,
      ...(set.names ? { name: [set.as, page.name].filter(Boolean).join('.') } : {}),
      action,
      middleware: [...set.middleware],
      wheres: {},
      meta: { ...set.meta, page: relative(root, page.file).replace(/\\/g, '/') },
    } satisfies RouteDef
  })
}
