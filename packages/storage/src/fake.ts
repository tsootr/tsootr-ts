import type { Application } from '@tsootr/core'
import { MemoryDisk } from './drivers'
import { DEFAULT_DISKS, Storage, type StorageConfig } from './storage'

/** Every configured disk replaced by one in memory, with assertions. */
export class StorageFake extends Storage {
  constructor(names: string[], defaultDisk: string, publicUrls: Record<string, string | undefined> = {}) {
    super(new Map(names.map((n) => [n, new MemoryDisk(n, publicUrls[n])])), defaultDisk)
  }

  /** Keys on a disk (the default one unless named). */
  keys(disk?: string): string[] {
    return [...(this.disk(disk) as MemoryDisk).files.keys()]
  }

  /** A file exists at `key`, or under it when `key` ends with `/` (generated names: `putFile`). */
  assertExists(key: string, disk?: string): void {
    if (!this.keys(disk).some((k) => (key.endsWith('/') ? k.startsWith(key) : k === key)))
      throw new Error(`Expected a file at "${key}"; stored: ${this.keys(disk).join(', ') || 'none'}`)
  }

  assertMissing(key: string, disk?: string): void {
    const found = this.keys(disk).filter((k) => (key.endsWith('/') ? k.startsWith(key) : k === key))
    if (found.length) throw new Error(`Expected no file at "${key}"; found ${found.join(', ')}`)
  }
}

/** Swap the app's `Storage` for a `StorageFake` with the same disk names; `app.restoreSwaps()` undoes it. */
export function installStorageFake(app: Application): StorageFake {
  const config = app.config<StorageConfig | undefined>('storage') ?? {}
  const disks = config.disks ?? DEFAULT_DISKS
  const names = Object.keys(disks)
  const publicUrls = Object.fromEntries(names.map((n) => [n, disks[n]?.publicUrl]))
  const fake = new StorageFake(names, config.default ?? names[0] ?? 'local', publicUrls)
  app.swap(Storage, fake)
  return fake
}
