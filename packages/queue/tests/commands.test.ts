import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, ConsoleIO } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { MakeJobCommand } from '../src'

const root = mkdtempSync(join(tmpdir(), 'tsootr-queue-'))
mkdirSync(join(root, 'modules/invoices'), { recursive: true })
afterAll(() => rmSync(root, { recursive: true, force: true }))

class Captured extends ConsoleIO {
  out = ''
  override write(text: string) {
    this.out += text
  }
  override error(text: string) {
    this.out += text
  }
}

const make = (args: Record<string, unknown>) => {
  const app = new Application({ root })
  const io = new Captured()
  app.instance(ConsoleIO, io)
  const code = runInContext({ app, scope: app.createScope() }, () => new MakeJobCommand().handle(args as never))
  return { code, out: io.out }
}

test('make:job writes modules/<m>/jobs/<name>.ts with the RFC 0006 name; the module must exist', () => {
  expect(make({ module: 'invoices', name: 'SendReminder' }).code).toBe(0)
  const file = readFileSync(join(root, 'modules/invoices/jobs/send-reminder.ts'), 'utf8')
  expect(file).toContain("name: 'invoices.send_reminder'")
  expect(file).toContain('export const sendReminder = defineJob({')
  const missing = make({ module: 'billing', name: 'Charge' })
  expect([missing.code, missing.out]).toEqual([1, expect.stringContaining('make:module billing')])
})
