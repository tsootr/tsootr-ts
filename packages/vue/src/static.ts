import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Application } from '@tsootr/core'
import { HttpKernel, Router } from '@tsootr/http'

/** The `vue.static` config section: what `tsootr build --static` renders beyond the links it finds. */
export type StaticConfig = {
  /** Pages no link reaches (the crawl starts from them too): `['/fr/', '/changelog']`, or a function giving them. */
  paths?: string[] | (() => string[] | Promise<string[]>)
  /** The output folder, from the app root (default `dist`). */
  out?: string
}

export type StaticOptions = {
  /** The output folder, absolute or from the app root. Emptied first. */
  out?: string
  /** More pages to start from. */
  paths?: string[]
  log?: (line: string) => void
}

export type StaticResult = {
  out: string
  /** The paths written, in the order they were rendered. */
  pages: string[]
  /** Internal links that answered neither a page nor a file: `{ from, to, status }`. */
  broken: { from: string; to: string; status: number }[]
  ms: number
}

/** A path no app routes, to render the app's 404 page into `404.html`. */
const NOT_FOUND_PROBE = '/__tsootr_static_404__'
/** Folders of the app that an output folder must never be (it is emptied). */
const SOURCES = ['public', 'modules', 'ui', 'config', 'lang', 'node_modules', '.git']

/**
 * Render the app to static files (RFC 0012 §7): every GET route without parameters, `vue.static.paths`, and every
 * internal link they lead to, through the HTTP kernel (no server). HTML pages go to `<path>/index.html`, other
 * responses to `<path>`, redirects to a page that redirects; `public/` (with the built assets) is copied as is, and
 * the app's 404 page becomes `404.html`. The app must be started; its routes see `x-tsootr-static: 1`.
 */
export async function exportStatic(app: Application, options: StaticOptions = {}): Promise<StaticResult> {
  const started = performance.now()
  const config = app.config<StaticConfig | undefined>('vue.static') ?? {}
  const out = resolve(app.rootDir, options.out ?? config.out ?? 'dist')
  guardOut(app.rootDir, out)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const publicDir = join(app.rootDir, 'public')
  if (existsSync(publicDir)) cpSync(publicDir, out, { recursive: true })

  const base = new URL(app.config<string | undefined>('app.url') ?? 'http://localhost')
  const kernel = app.resolve(HttpKernel)
  kernel.compile()
  const render = (path: string) =>
    kernel.handle(new Request(new URL(path, base), { headers: { accept: 'text/html', 'x-tsootr-static': '1' } }), {
      ip: '127.0.0.1',
    })

  const extra = typeof config.paths === 'function' ? await config.paths() : (config.paths ?? [])
  const queue: { path: string; from: string }[] = [...seeds(app), ...extra, ...(options.paths ?? [])].map((path) => ({
    path,
    from: '(start)',
  }))
  const seen = new Set<string>()
  const pages: string[] = []
  const broken: StaticResult['broken'] = []

  while (queue.length) {
    const { path, from } = queue.shift() as { path: string; from: string }
    if (seen.has(path)) continue
    seen.add(path)
    if (isFile(out, path)) continue // public/ or the built assets
    const res = await render(path)
    const type = res.headers.get('content-type') ?? ''
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      const to = res.headers.get('location') as string
      write(out, path, redirectPage(to))
      pages.push(path)
      const next = internal(to, base, path)
      if (next) queue.push({ path: next, from: path })
    } else if (res.status === 200) {
      const html = type.includes('text/html')
      const body = html ? await res.text() : new Uint8Array(await res.arrayBuffer())
      write(out, path, body, html)
      pages.push(path)
      if (typeof body === 'string')
        for (const link of links(body)) {
          const next = internal(link, base, path)
          if (next && !seen.has(next)) queue.push({ path: next, from: path })
        }
    } else broken.push({ from, to: path, status: res.status })
    options.log?.(`  ${res.status} ${path}`)
  }

  const notFound = await render(NOT_FOUND_PROBE)
  if (notFound.status === 404 && notFound.headers.get('content-type')?.includes('text/html'))
    writeFileSync(join(out, '404.html'), await notFound.text())

  return { out, pages, broken, ms: Math.round(performance.now() - started) }
}

/**
 * GET routes with no parameter and no domain, but the app's internals (`/_…`) and the routes of a group marked
 * `static: false` (the health probes, an API: `routes('/api', …, { static: false })`).
 */
function seeds(app: Application): string[] {
  return app
    .resolve(Router)
    .routes.filter(
      (r) =>
        r.method === 'GET' && !r.domain && !/[:*]/.test(r.path) && !r.path.startsWith('/_') && r.meta.static !== false,
    )
    .map((r) => r.path)
}

/** The `href` and `src` values of a page (`&amp;` decoded). */
export function links(html: string): string[] {
  const found: string[] = []
  for (const m of html.matchAll(/\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    found.push((m[1] ?? m[2] ?? '').replaceAll('&amp;', '&'))
  return found
}

/**
 * The path of a link when it stays on the site (`/guides/x`, `../x`, `https://<app.url host>/x`), without its query
 * and fragment; `undefined` for other sites, `mailto:`, `#top`, `data:`…
 */
export function internal(link: string, base: URL, from: string): string | undefined {
  if (!link || link.startsWith('#') || /^[a-z][a-z0-9+.-]*:(?!\/\/)/i.test(link)) return undefined
  let url: URL
  try {
    url = new URL(link, new URL(from, base))
  } catch {
    return undefined
  }
  if (url.origin !== base.origin) return undefined
  return url.pathname
}

/** Whether `path` names a file already in the output (copied from `public/`). */
function isFile(out: string, path: string): boolean {
  const file = join(out, decodeURIComponent(path))
  return existsSync(file) && statSync(file).isFile()
}

/** `/` → `index.html`, `/guides/x` → `guides/x/index.html`, `/sitemap.xml` (not HTML) → `sitemap.xml`. */
export function outputFile(path: string, html: boolean): string {
  const clean = decodeURIComponent(path).replace(/^\/+/, '')
  if (clean.split('/').includes('..')) throw new Error(`build --static: "${path}" leaves the output folder`)
  if (!html || /\.html?$/.test(clean)) return clean || 'index.html'
  return join(clean, 'index.html')
}

function write(out: string, path: string, body: string | Uint8Array, html = true): void {
  const file = join(out, outputFile(path, html))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body)
}

const escapeAttr = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

/** What a redirect becomes on a static host: a page that goes on at once, for people and for search engines. */
function redirectPage(to: string): string {
  const url = escapeAttr(to)
  return `<!doctype html><meta charset="utf-8"><title>Redirecting…</title><meta http-equiv="refresh" content="0; url=${url}"><link rel="canonical" href="${url}"><a href="${url}">${url}</a>\n`
}

/** The output folder is emptied first: never the app itself, a folder above it, or one of its source folders. */
function guardOut(root: string, out: string): void {
  const rel = relative(root, out)
  if (!rel || rel.startsWith('..') || SOURCES.includes(rel.split(sep)[0] as string))
    throw new Error(`build --static: the output folder must be a new folder inside the app, not "${out}"`)
}
