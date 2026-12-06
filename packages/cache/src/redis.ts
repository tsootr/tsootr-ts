import { type Duration, parseDuration } from '@tsootr/core'
import { RedisClient } from 'bun'

/** `cache.redis`: the optional Redis connection (RFC 0003: `REDIS_URL`). */
export type RedisConfig = {
  url: string
  /** Prefix for every key, so apps can share a Redis. Default none. */
  prefix?: string
  /** How long `ping()` (boot, `/health/ready`) waits for an answer. Default `'5s'`. */
  connectTimeout?: Duration
}

type Reply = unknown

/** A Redis connection (Bun's built-in `RedisClient`, so no dependency) with a key prefix and a Lua helper. */
export class Redis {
  readonly client: RedisClient
  private readonly shas = new Map<string, string>()

  constructor(
    readonly url: string,
    readonly prefix = '',
    readonly options: { autoReconnect?: boolean; connectTimeout?: Duration } = {},
    client?: RedisClient,
  ) {
    this.client =
      client ?? new RedisClient(url, { autoReconnect: options.autoReconnect ?? true, enableOfflineQueue: true })
  }

  /** The key with the prefix. */
  key(key: string): string {
    return this.prefix + key
  }

  send(command: string, args: (string | number)[] = []): Promise<Reply> {
    return this.client.send(command, args.map(String))
  }

  /**
   * Run a Lua script: `EVALSHA`, loading it on first use and again after `NOSCRIPT` (a restarted Redis).
   * Keys are prefixed here.
   */
  async eval(script: string, keys: string[], args: (string | number)[] = []): Promise<Reply> {
    let sha = this.shas.get(script)
    if (!sha) {
      sha = (await this.send('SCRIPT', ['LOAD', script])) as string
      this.shas.set(script, sha)
    }
    const call = () => this.send('EVALSHA', [sha as string, keys.length, ...keys.map((k) => this.key(k)), ...args])
    try {
      return await call()
    } catch (error) {
      if (!String(error).includes('NOSCRIPT')) throw error
      this.shas.delete(script)
      return this.eval(script, keys, args)
    }
  }

  /** Fails after `connectTimeout` instead of waiting for a server that is not there (commands queue offline). */
  async ping(): Promise<void> {
    const timeout = parseDuration(this.options.connectTimeout ?? '5s')
    const reply = await Promise.race([
      this.send('PING'),
      Bun.sleep(timeout).then(() => {
        throw new Error(`Redis at ${new URL(this.url).host} did not answer within ${timeout} ms`)
      }),
    ])
    if (reply !== 'PONG') throw new Error(`Redis PING answered ${String(reply)}`)
  }

  /** Every key under the prefix matching `pattern` (SCAN, never KEYS). */
  async *scan(pattern: string): AsyncGenerator<string> {
    let cursor = '0'
    do {
      const [next, keys] = (await this.send('SCAN', [cursor, 'MATCH', this.key(pattern), 'COUNT', 500])) as [
        string,
        string[],
      ]
      cursor = next
      for (const k of keys) yield k
    } while (cursor !== '0')
  }

  close(): void {
    this.client.close()
  }
}
