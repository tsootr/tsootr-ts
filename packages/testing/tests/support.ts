import { afterAll } from 'bun:test'
import { SQL } from 'bun'
import { createApp } from './fixture/main'

export const DATABASE_URL = process.env.DATABASE_URL

/** The fixture app on a throwaway database, created now and dropped after the file's tests. */
export async function throwawayApp() {
  const name = `tsootr_testing_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const base = new URL(DATABASE_URL ?? 'postgres://x')
  const admin = new SQL(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 })
  await admin.unsafe(`create database "${name}"`)
  afterAll(async () => {
    await admin.unsafe(`drop database if exists "${name}" with (force)`)
    await admin.close()
  })
  return () => createApp(Object.assign(new URL(base), { pathname: `/${name}` }).toString())
}
