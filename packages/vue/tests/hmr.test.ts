import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE, vueApp } from './support'

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium')

/** A copy of the fixture the test may edit, with @tsootr/vue (and @acme/ui) linked like an app installs them. */
function fixtureCopy(): string {
  const dir = mkdtempSync(join(import.meta.dir, '.hmr-'))
  for (const part of ['modules', 'ui', 'lang']) cpSync(join(FIXTURE, part), join(dir, part), { recursive: true })
  cpSync(join(FIXTURE, 'package.json'), join(dir, 'package.json'))
  mkdirSync(join(dir, 'node_modules/@tsootr'), { recursive: true })
  symlinkSync(join(import.meta.dir, '..'), join(dir, 'node_modules/@tsootr/vue'), 'dir')
  mkdirSync(join(dir, 'node_modules/@acme'), { recursive: true })
  symlinkSync(join(import.meta.dir, 'fixture-packages/acme-ui'), join(dir, 'node_modules/@acme/ui'), 'dir')
  return dir
}

let serverLog = ''

/** The dev server (`hmr-server.ts`) in a child process; resolves once it listens. */
async function devServer(root: string, hmr: boolean) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'hmr-server.ts'), root], {
    env: { ...process.env, TSOOTR_DEV: '1', TSOOTR_HMR: hmr ? '1' : '0' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  // the server's log, shown when a step times out
  serverLog = ''
  ;(async () => {
    for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) serverLog += new TextDecoder().decode(chunk)
  })()
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  let out = ''
  while (!/PORT (\d+)/.test(out)) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`dev server exited: ${serverLog}`)
    out += new TextDecoder().decode(value)
  }
  return { proc, base: `http://127.0.0.1:${/PORT (\d+)/.exec(out)?.[1]}` }
}

/** Headless Chrome driven over the DevTools protocol: navigate, then evaluate expressions in the page. */
async function browser() {
  const profile = mkdtempSync(join(tmpdir(), 'tsootr-chrome-'))
  const proc = Bun.spawn(
    [
      chrome as string,
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  )
  // Chrome prints "DevTools listening on ws://127.0.0.1:<port>/…" once the protocol is up
  let log = ''
  const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader()
  const end = Date.now() + 30_000
  while (!/DevTools listening on ws:\/\/[^:]+:(\d+)/.test(log)) {
    const { value, done } = await Promise.race([
      reader.read(),
      Bun.sleep(Math.max(0, end - Date.now())).then(() => ({ value: undefined, done: true })),
    ])
    if (done) throw new Error(`Chrome did not start its DevTools endpoint:\n${log.slice(-2000)}`)
    log += new TextDecoder().decode(value)
  }
  // keep draining stderr so Chrome never blocks on a full pipe
  ;(async () => {
    while (!(await reader.read()).done) {}
  })().catch(() => {})
  const port = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(log)?.[1]
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
    type: string
    webSocketDebuggerUrl: string
  }[]
  const ws = new WebSocket(targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl as string)
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let next = 0
  const waiting = new Map<number, (v: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(String(e.data))
    waiting.get(msg.id)?.(msg)
    waiting.delete(msg.id)
  })
  const send = (method: string, params: object = {}) =>
    new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
      const id = ++next
      waiting.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression: string) =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value
  /** Wait until `expression` is truthy in the page. */
  const until = async (expression: string, ms = 15_000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await evaluate(expression).catch(() => false)) return
      await Bun.sleep(100)
    }
    const where = await evaluate(`location.href + ' ' + document.body?.innerHTML.slice(0, 600)`).catch(String)
    throw new Error(`timed out waiting for: ${expression}\npage: ${where}\nserver log:\n${serverLog}`)
  }
  return {
    goto: (url: string) => send('Page.navigate', { url }),
    evaluate,
    until,
    close() {
      ws.close()
      proc.kill()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

const edit = (file: string, from: string | RegExp, to: string) => {
  const source = readFileSync(file, 'utf8')
  const next = source.replace(from, to)
  if (next === source) throw new Error(`edit did not apply to ${file}`)
  writeFileSync(file, next)
}

// the counter island's state: count is 2 once mounted (onMounted: 1 → 2); the test sets it to 41
const COUNT = `document.querySelector('.counter')?.dataset.count`
const SET_COUNT = `document.querySelector('tsootr-island[data-island="trips/counter"]').__vue_app__._instance.setupState.count = 41`

describe.skipIf(!chrome)('HMR under tsootr dev (Chrome headless)', () => {
  let root = ''
  let server: Awaited<ReturnType<typeof devServer>> | undefined
  let page: Awaited<ReturnType<typeof browser>> | undefined
  beforeAll(async () => {
    root = fixtureCopy()
    server = await devServer(root, true)
    page = await browser()
  }, 60_000)
  afterAll(() => {
    page?.close()
    server?.proc.kill()
    rmSync(root, { recursive: true, force: true })
  })

  test('going back and forth between pages never runs out of connections (the live stream closes on pagehide)', async () => {
    // pages kept in the back/forward cache used to keep their /__tsootr/live stream: after six (the browser's limit
    // per host over HTTP/1.1) every request waited
    // navigations started by the page itself (a link, location.assign): those put the old page in that cache
    await page?.goto(`${server?.base}/islands`)
    await page?.until(`document.documentElement.dataset.tsootrLive === 'open'`)
    for (let i = 0; i < 8; i++) {
      for (const path of ['/plain', '/islands']) {
        await page?.evaluate(`setTimeout(() => location.assign('${path}'))`)
        await page?.until(
          `location.pathname === '${path}' && document.readyState === 'complete' && document.documentElement.dataset.tsootrLive === 'open'`,
          5_000,
        )
      }
    }
  }, 120_000)

  test('a template change re-renders the island in place and keeps its state', async () => {
    const p = page as NonNullable<typeof page>
    await p.goto(`${server?.base}/islands`)
    await p.until(`${COUNT} === '2' && document.documentElement.dataset.tsootrLive === 'open'`)
    await p.evaluate(`window.__sameDocument = true; ${SET_COUNT}`)
    await p.until(`${COUNT} === '41'`)
    edit(join(root, 'modules/trips/components/counter.vue'), '<output', '<b class="hot">hot</b><output')
    await p.until(`!!document.querySelector('.counter .hot')`)
    expect(await p.evaluate('window.__sameDocument')).toBe(true)
    expect(await p.evaluate(COUNT)).toBe('41')
  }, 60_000)

  test('a script change remounts the island without reloading the page', async () => {
    const p = page as NonNullable<typeof page>
    edit(join(root, 'modules/trips/components/counter.vue'), 'count.value++', 'count.value += 10')
    await p.until(`${COUNT} === '11'`)
    expect(await p.evaluate('window.__sameDocument')).toBe(true)
  }, 60_000)

  test('a component style change replaces that component’s <style> only', async () => {
    const p = page as NonNullable<typeof page>
    await p.goto(`${server?.base}/plain`)
    await p.until(`!!document.querySelector('.plain') && document.documentElement.dataset.tsootrLive === 'open'`)
    await p.evaluate('window.__sameDocument = true')
    edit(join(root, 'modules/trips/views/plain.vue'), 'margin: 0;', 'margin: 0; color: rgb(1, 2, 3);')
    await p.until(`getComputedStyle(document.querySelector('.plain')).color === 'rgb(1, 2, 3)'`)
    expect(await p.evaluate('window.__sameDocument')).toBe(true)
  }, 60_000)

  test('a server-only template change reloads the page, which renders the new template', async () => {
    const p = page as NonNullable<typeof page>
    edit(join(root, 'modules/trips/views/plain.vue'), 'No layout, no islands.', 'Edited on the server.')
    await p.until(`document.querySelector('.plain')?.textContent === 'Edited on the server.'`)
    expect(await p.evaluate('window.__sameDocument')).toBeUndefined()
  }, 60_000)
})

describe.skipIf(!chrome)('tsootr dev --no-hmr (Chrome headless)', () => {
  test('a template change reloads the page instead', async () => {
    const root = fixtureCopy()
    const server = await devServer(root, false)
    const page = await browser()
    try {
      await page.goto(`${server.base}/islands`)
      await page.until(`${COUNT} === '2' && document.documentElement.dataset.tsootrLive === 'open'`)
      await page.evaluate('window.__sameDocument = true')
      edit(join(root, 'modules/trips/components/counter.vue'), '<output', '<b class="hot">hot</b><output')
      await page.until(`!!document.querySelector('.counter .hot')`)
      expect(await page.evaluate('window.__sameDocument')).toBeUndefined()
    } finally {
      page.close()
      server.proc.kill()
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})

test('pages: a page file added under tsootr dev answers without a restart; deleted, it is a 404', async () => {
  const root = fixtureCopy()
  const server = await devServer(root, false)
  try {
    const status = async (path: string) => (await fetch(`${server.base}${path}`)).status
    const until = async (path: string, want: number) => {
      const end = Date.now() + 15_000
      while ((await status(path)) !== want) {
        if (Date.now() > end) throw new Error(`${path} never answered ${want}\n${serverLog}`)
        await Bun.sleep(100)
      }
    }
    expect(await status('/help')).toBe(200)
    expect(await status('/help/new')).toBe(404)
    const file = join(root, 'modules/trips/views/pages-help/new.vue')
    writeFileSync(file, '<template><p>A new page</p></template>\n')
    await until('/help/new', 200)
    expect(await (await fetch(`${server.base}/help/new`)).text()).toContain('A new page')
    rmSync(file)
    await until('/help/new', 404)
    // a new folder of pages
    mkdirSync(join(root, 'modules/trips/views/pages-help/faq'))
    writeFileSync(join(root, 'modules/trips/views/pages-help/faq/index.vue'), '<template><p>FAQ</p></template>\n')
    await until('/help/faq', 200)
  } finally {
    server.proc.kill()
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('outside tsootr dev there is no live endpoint and no dev client', async () => {
  const { app, call } = await vueApp((r) => r.get('/p', () => new Response('ok')))
  expect((await call('/__tsootr/live')).status).toBe(404)
  await app.shutdown()
})
