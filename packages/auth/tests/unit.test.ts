import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, type AuthUser, ConsoleIO, Logger } from '@tsootr/core'
import { runInContext } from '@tsootr/core/internal'
import { Notifier, type Outbound } from '@tsootr/notification'
import { type AccessToken, Gate, Hash, MakePolicyCommand, Policy, tokenCan } from '../src'
import { notificationSender } from '../src/otp-sender'
import { checkPolicy } from '../src/policy'

describe('Hash', () => {
  test('argon2id by default; verify is false for a wrong password or a malformed hash', async () => {
    const hash = new Hash({ memoryCost: 4096, timeCost: 1 })
    const stored = await hash.make('correct horse')
    expect(stored).toStartWith('$argon2id$')
    expect(await hash.verify('correct horse', stored)).toBe(true)
    expect(await hash.verify('wrong', stored)).toBe(false)
    expect(await hash.verify('x', 'not-a-hash')).toBe(false)
    expect(await hash.verify('x', null)).toBe(false)
  })

  test('needsRehash when the parameters or the algorithm changed', async () => {
    const stored = await new Hash({ memoryCost: 4096, timeCost: 1 }).make('pw')
    expect(new Hash({ memoryCost: 4096, timeCost: 1 }).needsRehash(stored)).toBe(false)
    expect(new Hash({ memoryCost: 8192, timeCost: 1 }).needsRehash(stored)).toBe(true)
    expect(new Hash({ algorithm: 'bcrypt', cost: 4 }).needsRehash(stored)).toBe(true)
  })
})

test('tokenCan: exact abilities, `*`, and `prefix:*`', () => {
  const token = (abilities: string[]) => ({ abilities }) as AccessToken
  expect(tokenCan(token(['*']), 'anything')).toBe(true)
  expect(tokenCan(token(['invoices:read']), 'invoices:read')).toBe(true)
  expect(tokenCan(token(['invoices:read']), 'invoices:write')).toBe(false)
  expect(tokenCan(token(['invoices:*']), 'invoices:write')).toBe(true)
  expect(tokenCan(token(['invoices:*']), 'customers:read')).toBe(false)
})

type User = AuthUser & { id: string; role: string }
const ada = { id: 'u1', role: 'staff' } as User
const root = { id: 'u0', role: 'admin' } as User

class InvoicePolicy extends Policy {
  before(user: User) {
    return user.role === 'admin' ? true : undefined
  }
  view(user: User, invoice: { ownerId: string }) {
    return invoice.ownerId === user.id
  }
}

describe('policies and gates', () => {
  test('before() decides first; otherwise the ability; only `true` allows', async () => {
    const policy = new InvoicePolicy()
    expect(await checkPolicy(policy, 'view', ada, [{ ownerId: 'u1' }])).toBe(true)
    expect(await checkPolicy(policy, 'view', ada, [{ ownerId: 'u2' }])).toBe(false)
    expect(await checkPolicy(policy, 'view', root, [{ ownerId: 'u2' }])).toBe(true)
    await expect(checkPolicy(policy, 'delete', ada, [])).rejects.toThrow('InvoicePolicy has no ability "delete"')
  })

  test('gates: defined by name, async allowed, unknown names throw', async () => {
    const gate = new Gate().define('admin.access', async (user: User) => user.role === 'admin')
    expect(await gate.allows(root, 'admin.access', [])).toBe(true)
    expect(await gate.allows(ada, 'admin.access', [])).toBe(false)
    await expect(gate.allows(ada, 'reports.view', [])).rejects.toThrow('No gate named "reports.view"')
  })
})

describe('one-time codes over notification channels', () => {
  const sent: Outbound[] = []
  const record = async (o: Outbound) => {
    sent.push(o)
    return {}
  }
  const notifier = new Notifier(new Application().singleton(Logger, () => Logger.null()))
    .extend('sms', { send: record })
    .extend('whatsapp', { send: record })
  const t = (key: string, params: object) => `${key} ${JSON.stringify(params)}`
  const message = { destination: '+254712345678', code: '482913', purpose: 'login', expiresInMinutes: 10 }

  test('SMS: the translated text, sent now (no job, no delivery record); WhatsApp: the otp_code template', async () => {
    const send = notificationSender(notifier, t)
    await send({ ...message, channel: 'sms' })
    await send({ ...message, channel: 'whatsapp', locale: 'fr' })
    expect(sent.map((s) => [s.route, s.message, s.type])).toEqual([
      ['+254712345678', 'auth.otp.sms {"code":"482913","minutes":10}', 'auth.otp.login'],
      ['+254712345678', { template: 'otp_code', language: 'fr', params: ['482913'] }, 'auth.otp.login'],
    ])
  })
})

describe('make:policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'tsootr-auth-'))
  mkdirSync(join(root, 'modules/invoices'), { recursive: true })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('writes modules/<m>/policies/<name>-policy.ts', () => {
    const io = new (class extends ConsoleIO {
      override write() {}
      override error() {}
    })()
    const app = new Application({ root }).instance(ConsoleIO, io)
    const run = (module: string) =>
      runInContext({ app, scope: app.createScope() }, () =>
        new MakePolicyCommand().handle({ module, name: 'Invoice', force: false } as never),
      )
    expect(run('invoices')).toBe(0)
    expect(readFileSync(join(root, 'modules/invoices/policies/invoice-policy.ts'), 'utf8')).toContain(
      'export class InvoicePolicy extends Policy',
    )
    expect(run('nope')).toBe(1)
  })
})
