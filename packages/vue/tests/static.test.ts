import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Application } from '@tsootr/core'
import { redirect } from '@tsootr/http'
import { exportStatic, view } from '../src'
import { internal, links, outputFile } from '../src/static'
import { FIXTURE, load, vueApp } from './support'

const OUT = `dist-test-${process.pid}`
const out = (file: string) => join(FIXTURE, OUT, file)
const html = (body: string) => new Response(`<!doctype html>${body}`, { headers: { 'content-type': 'text/html' } })

let app: Application | undefined
afterEach(async () => {
  await app?.shutdown()
  app = undefined
  const { rmSync } = await import('node:fs')
  rmSync(join(FIXTURE, OUT), { recursive: true, force: true })
})

describe('exportStatic()', () => {
  test('renders the routes and the pages they link to, copies public/, and writes the 404 page', async () => {
    const Plain = await load('views/plain')
    const guides: Record<string, string> = { start: 'Getting started', deploy: 'Deploying' }
    ;({ app } = await vueApp((r) => {
      r.get('/', () =>
        html(`<a href="/guides/start">Start</a> <a href='guides/deploy#top'>Deploy</a> <img src="/img/dot.png">
          <a href="https://example.test/plain?x=1&amp;y=2">abs</a> <a href="https://elsewhere.test/x">out</a>
          <a href="mailto:hi@example.test">mail</a> <a href="#main">skip</a>`),
      )
      r.get('/guides/:slug', ({ params }) => html(`<h1>${guides[params.slug as string]}</h1><a href="../">Home</a>`))
      r.get('/plain', () => view(Plain, {}))
      r.get('/sitemap.xml', () => new Response('<urlset/>', { headers: { 'content-type': 'application/xml' } }))
      r.get('/old', () => redirect().to('/guides/start'))
      r.get('/hidden', () => html('<p>linked from nowhere</p>'))
      r.get('/_internal', () => html('internal'))
      r.group({ static: false }, (r) => r.get('/api/status', () => ({ ok: true })))
    }))

    const result = await exportStatic(app, { out: OUT, paths: ['/old'] })

    expect(result.broken).toEqual([])
    expect(result.pages).toEqual(
      expect.arrayContaining(['/', '/guides/start', '/guides/deploy', '/plain', '/sitemap.xml', '/old', '/hidden']),
    )
    // the app's internals, a group marked `static: false`, and the health probes are not pages
    for (const path of ['/_internal', '/api/status', '/_health', '/health/live'])
      expect(result.pages).not.toContain(path)
    expect(readFileSync(out('index.html'), 'utf8')).toContain('href="/guides/start"')
    expect(readFileSync(out('guides/start/index.html'), 'utf8')).toContain('Getting started')
    expect(readFileSync(out('guides/deploy/index.html'), 'utf8')).toContain('Deploying') // found through a link
    expect(readFileSync(out('plain/index.html'), 'utf8')).toContain('No layout, no islands.') // a Vue view
    expect(readFileSync(out('sitemap.xml'), 'utf8')).toBe('<urlset/>') // not HTML: at its own path
    expect(readFileSync(out('old/index.html'), 'utf8')).toContain('url=/guides/start') // a redirect page
    expect(existsSync(out('img/dot.png'))).toBe(true) // public/, as is
    expect(existsSync(out('404.html'))).toBe(true)
  })

  test('a broken internal link is reported with the page that links to it', async () => {
    ;({ app } = await vueApp((r) => {
      r.get('/', () => html('<a href="/guides/missing">x</a> <a href="/img/dot.png">ok</a>'))
    }))
    const { broken } = await exportStatic(app, { out: OUT })
    expect(broken).toEqual([{ from: '/', to: '/guides/missing', status: 404 }])
  })

  test('the output folder must be a new folder inside the app (it is emptied)', async () => {
    ;({ app } = await vueApp())
    for (const bad of ['.', '..', 'public', 'modules/x', '/tmp'])
      await expect(exportStatic(app, { out: bad })).rejects.toThrow(/must be a new folder inside the app/)
  })
})

describe('links, internal(), outputFile()', () => {
  const base = new URL('https://example.test')

  test('href and src values, single or double quoted, entities decoded', () => {
    expect(links(`<a href="/a?x=1&amp;y=2">a</a><img src='/i.png'><link rel="x" href="/s.css">`)).toEqual([
      '/a?x=1&y=2',
      '/i.png',
      '/s.css',
    ])
  })

  test('links on the site become paths; other sites, schemes and fragments are left', () => {
    expect(internal('/a/b?q=1#x', base, '/')).toBe('/a/b')
    expect(internal('c', base, '/a/b/')).toBe('/a/b/c')
    expect(internal('../c', base, '/a/b')).toBe('/c')
    expect(internal('https://example.test/d', base, '/')).toBe('/d')
    for (const other of ['https://other.test/x', '//other.test/x', 'mailto:a@b.c', 'tel:+254', '#top', 'data:x', ''])
      expect(internal(other, base, '/')).toBeUndefined()
  })

  test('pages are folders with an index.html; other files keep their name', () => {
    expect(outputFile('/', true)).toBe('index.html')
    expect(outputFile('/guides/start', true)).toBe('guides/start/index.html')
    expect(outputFile('/guides/start/', true)).toBe('guides/start/index.html')
    expect(outputFile('/about.html', true)).toBe('about.html')
    expect(outputFile('/feed.json', false)).toBe('feed.json')
    expect(outputFile('/caf%C3%A9', true)).toBe('café/index.html')
    expect(() => outputFile('/a/%2e%2e/%2e%2e/x', true)).toThrow(/leaves the output folder/)
  })
})
