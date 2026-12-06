import { afterEach, expect, test } from 'bun:test'
import { v } from '../src'
import { createForm } from '../src/form'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

type Call = { url: string; init: RequestInit; aborted: () => boolean }
/** fetch answers with `answer(call)`, after `delay(call)` ms; aborted calls reject like the real fetch. */
function stub(answer: (call: Call, n: number) => Response, delay: (n: number) => number = () => 0) {
  const calls: Call[] = []
  globalThis.fetch = ((url: string, init: RequestInit) => {
    const call: Call = { url, init, aborted: () => !!init.signal?.aborted }
    const n = calls.push(call) - 1
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(answer(call, n)), delay(n))
      init.signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  }) as typeof fetch
  return calls
}
const problem = (errors: Record<string, string[]>) =>
  new Response(JSON.stringify({ errors }), { status: 422, headers: { 'content-type': 'application/json' } })
const ok = () => new Response(null, { status: 204 })

test('a newer validation round aborts the one in flight: a slow old answer never overwrites a new one', async () => {
  // the first answer is slow and says "taken"; the second is quick and says fine
  const calls = stub(
    (_c, n) => (n === 0 ? problem({ email: ['Already taken.'] }) : ok()),
    (n) => (n === 0 ? 80 : 5),
  )
  const form = createForm({ email: 'taken@example.test' }, { action: '/register', validationTimeout: 1 })
  const first = form.validate('email')
  await Bun.sleep(10) // the first request is in flight
  form.data.email = 'free@example.test'
  const second = form.validate('email')
  expect(await second).toBe(true)
  expect(await first).toBe(false) // superseded, not "taken"
  expect(calls).toHaveLength(2)
  expect(calls[0]?.aborted()).toBe(true)
  await Bun.sleep(100)
  expect(form.errors).toEqual({}) // the old "taken" never landed
  expect(form.valid('email')).toBe(true)
})

test('a submit cancels a pending validation and one in flight', async () => {
  const calls = stub((c) =>
    c.init.headers && (c.init.headers as Record<string, string>)['x-tsootr-validate']
      ? problem({ email: ['Already taken.'] })
      : problem({ name: ['Required.'] }),
  )
  const form = createForm({ email: 'x@y.z', name: '' }, { action: '/register', validationTimeout: 50 })
  const pending = form.validate('email') // still waiting for its debounce
  const submitted = await form.submit()
  expect(submitted).toBe(false)
  expect(await pending).toBe(false)
  await Bun.sleep(80)
  expect(calls.filter((c) => (c.init.headers as Record<string, string>)['x-tsootr-validate'])).toHaveLength(0)
  expect(form.errors).toEqual({ name: 'Required.' }) // the submit's errors, untouched
})

test('validating per field; callbacks; setValidationTimeout()', async () => {
  stub(
    () => problem({ email: ['Already taken.'] }),
    () => 20,
  )
  const form = createForm({ email: 'a@b.c', name: 'Ada' }, { action: '/register' }).setValidationTimeout(1)
  const seen: string[] = []
  const running = form.validate(['email'], {
    onSuccess: () => seen.push('ok'),
    onValidationError: (errors) => seen.push(`errors:${Object.keys(errors).join()}`),
  })
  await Bun.sleep(8)
  expect([form.validating, form.isValidating('email'), form.isValidating('name')]).toEqual([true, true, false])
  await running
  expect(form.validating).toBe(false)
  expect(seen).toEqual(['errors:email'])
})

test('files are left out of validate-only requests unless validateFiles()', async () => {
  const calls = stub(() => ok())
  const avatar = new File([new Uint8Array(8)], 'a.png', { type: 'image/png' })
  const form = createForm({ name: 'Ada', avatar }, { action: '/profile', validationTimeout: 1 })
  await form.validate('avatar')
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ name: 'Ada' })
  form.validateFiles()
  await form.validate('avatar')
  const sent = calls[1]?.init.body as FormData
  expect(sent).toBeInstanceOf(FormData)
  expect(sent.get('avatar')).toBeInstanceOf(File)
})

test('client mode checks in the browser with the v schema; subscribe() is told of changes', async () => {
  const calls = stub(() => ok())
  const form = createForm(
    { title: '' },
    { schema: v.object({ title: v.string().min(3) }), message: (issue) => `bad:${issue.message}` },
  )
  let renders = 0
  const off = form.subscribe(() => {
    renders++
  })
  expect(await form.validate('title')).toBe(false)
  expect(form.errors.title).toStartWith('bad:')
  form.set('title', 'Tana')
  expect(await form.validate('title')).toBe(true)
  await Bun.sleep(0)
  expect(renders).toBeGreaterThan(0)
  off()
  expect(calls).toHaveLength(0)
})
