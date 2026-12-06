import { join } from 'node:path'
import { Application, type AuthUser, Clock, FakeClock, Logger, type ProviderClass } from '@tsootr/core'
import { Database, DatabaseProvider, id, Migrator, Repository, sql, table, text } from '@tsootr/database'
import { HttpKernel, HttpProvider, type RouteRegistrar, Router } from '@tsootr/http'
import { SQL } from 'bun'
import { AuthProvider } from '../src'

export const DATABASE_URL = process.env.DATABASE_URL

export const users = table('users', {
  id: id(),
  name: text(),
  email: text().nullable(),
  phone: text().nullable(),
  passwordHash: text().nullable(),
  role: text().default('staff'),
})
export class UserRepository extends Repository(users) {}

declare module '@tsootr/core' {
  interface AuthUser {
    id: string
    name: string
    role: string
  }
}

/**
 * An app on a throwaway database: http, database and auth (fast argon2 parameters), a `users` table, the auth
 * migration, a frozen clock, and these routes.
 */
export async function authApp(routes: (r: RouteRegistrar) => void, extra: ProviderClass[] = [], configs = {}) {
  const name = `tsootr_auth_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  await admin.unsafe(`create database "${name}"`)
  const clock = new FakeClock('UTC', '2027-03-01T08:00:00Z')
  const app = new Application({
    root: '/nonexistent-tsootr-test-root',
    configs: {
      app: { name: 'Shop', url: 'https://example.test', key: 'k'.repeat(32), env: 'test' },
      database: { url: Object.assign(new URL(base), { pathname: `/${name}` }).toString() },
      auth: { users: UserRepository, passwords: { memoryCost: 4096, timeCost: 1 } },
      ...configs,
    },
  }).useProviders([HttpProvider, DatabaseProvider, AuthProvider, ...extra])
  if (!process.env.AUTH_DEBUG) app.singleton(Logger, () => Logger.null()).instance(Clock, clock)
  await app.start()
  const db = app.resolve(Database)
  await db.exec(sql`create table users (id uuid primary key, name text not null, email text unique, phone text unique,
    password_hash text, role text not null default 'staff')`)
  await new Migrator(db, {
    packageMigrations: [{ dir: join(import.meta.dir, '../migrations'), module: 'auth' }],
  }).migrate()
  app.resolve(Router).load(routes)
  const kernel = app.resolve(HttpKernel).compile()
  return {
    app,
    db,
    clock,
    users: () => app.resolve(UserRepository),
    call: (path: string, init: RequestInit = {}) =>
      kernel.handle(new Request(new URL(path, 'http://example.test'), init)),
    async drop() {
      await app.shutdown()
      await admin.unsafe(`drop database if exists "${name}" with (force)`)
      await admin.close()
    },
  }
}

/** A tiny browser: keeps cookies between requests; posts forms as HTML pages do. */
export function browser(call: (path: string, init?: RequestInit) => Promise<Response>) {
  const jar = new Map<string, string>()
  const send = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    const res = await call(path, { ...init, headers })
    for (const c of res.headers.getSetCookie()) {
      const [k, ...rest] = (c.split(';')[0] ?? '').split('=')
      if (k) jar.set(k, rest.join('='))
    }
    return res
  }
  return Object.assign(send, {
    jar,
    post: (path: string, fields: Record<string, string>) =>
      send(path, { method: 'POST', headers: { accept: 'text/html' }, body: new URLSearchParams(fields) }),
    get: (path: string, accept = 'text/html') => send(path, { headers: { accept } }),
  })
}

export type { AuthUser }
