import { afterAll, expect, test } from 'bun:test'
import { Redis, RedisPubSub } from '../src'

const url = process.env.REDIS_URL
const prefix = `tsootr-pubsub-test-${process.pid}:`
const opened: RedisPubSub[] = []
const redis = url ? new Redis(url, prefix) : undefined
afterAll(async () => {
  for (const p of opened) await p.close()
  redis?.close()
})

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await Bun.sleep(10)
}

test.skipIf(!url)('RedisPubSub: a message published by one connection reaches the subscribers of another', async () => {
  const a = new RedisPubSub(redis as Redis) // a web process
  const b = new RedisPubSub(new Redis(url as string, prefix)) // a worker
  opened.push(a, b)
  const got: string[] = []
  const off = await a.subscribe('chats.1', (m, topic) => {
    got.push(`${topic}:${m}`)
  })
  await a.subscribe('chats.1', (m) => {
    got.push(`second:${m}`)
  })
  await b.publish('chats.1', 'hello')
  await b.publish('chats.2', 'not for us')
  await until(() => got.length >= 2)
  expect(got.sort()).toEqual(['chats.1:hello', 'second:hello'])

  await off()
  await b.publish('chats.1', 'again')
  await until(() => got.length >= 3)
  expect(got.filter((g) => g.endsWith('again'))).toEqual(['second:again'])
})

test.skipIf(!url)('RedisPubSub: topics are under the prefix; another app does not hear them', async () => {
  const mine = new RedisPubSub(new Redis(url as string, prefix))
  const other = new RedisPubSub(new Redis(url as string, 'another-app:'))
  opened.push(mine, other)
  const got: string[] = []
  await other.subscribe('news', (m) => {
    got.push(m)
  })
  await mine.publish('news', 'x')
  await Bun.sleep(100)
  expect(got).toEqual([])
})
