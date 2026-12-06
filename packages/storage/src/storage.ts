import { isAbsolute, join } from 'node:path'
import { TsootrError } from '@tsootr/core'
import type { Body, Disk, PutOptions, SignedUrlOptions, UploadRules, UploadUrlOptions } from './disk'
import { LocalDisk, MemoryDisk, S3Disk, type S3DiskConfig } from './drivers'

export type DiskConfig =
  | { driver: 'local'; root: string; publicUrl?: string }
  | S3DiskConfig
  | { driver: 'memory'; publicUrl?: string }

/** `config/storage.ts`. Without it: one `local` disk at `storage/app`. */
export type StorageConfig = { default?: string; disks?: Record<string, DiskConfig> }

export const DEFAULT_DISKS: Record<string, DiskConfig> = { local: { driver: 'local', root: 'storage/app' } }

/** Build a disk from its config; a relative local root is resolved against the app root. */
export function createDisk(name: string, config: DiskConfig, rootDir: string): Disk {
  switch (config.driver) {
    case 'local':
      return new LocalDisk(name, isAbsolute(config.root) ? config.root : join(rootDir, config.root), config.publicUrl)
    case 's3': {
      const { driver: _, publicUrl, ...options } = config
      return new S3Disk(name, options, publicUrl)
    }
    case 'memory':
      return new MemoryDisk(name, config.publicUrl)
    default:
      throw new TsootrError(
        'storage.unknown_driver',
        `Unknown storage driver "${(config as { driver: string }).driver}" (local, s3, memory)`,
      )
  }
}

/**
 * The configured disks: `ctx.get(Storage)`. Its methods use the default disk; `disk(name)` picks another.
 * Uploaded files never live under `public/`: they are read back through a signed URL, or a public disk's URL.
 *
 * ```ts
 * const key = await ctx.get(Storage).putFile(`invoices/${invoice.id}`, file)     // type sniffed from the bytes
 * const url = await ctx.get(Storage).signedUrl(key, { expiresIn: '10m', download: 'Invoice.pdf' })
 * ```
 */
export class Storage {
  constructor(
    private readonly disks: ReadonlyMap<string, Disk>,
    readonly defaultDisk: string,
  ) {
    if (!disks.has(defaultDisk)) throw new TsootrError('storage.unknown_disk', `No disk "${defaultDisk}" configured`)
  }

  disk(name = this.defaultDisk): Disk {
    const disk = this.disks.get(name)
    if (!disk) throw new TsootrError('storage.unknown_disk', `No disk "${name}" (config storage.disks)`)
    return disk
  }
  names(): string[] {
    return [...this.disks.keys()]
  }

  put(key: string, data: Body, options?: PutOptions) {
    return this.disk().put(key, data, options)
  }
  putFile(dir: string, file: Blob) {
    return this.disk().putFile(dir, file)
  }
  get(key: string) {
    return this.disk().get(key)
  }
  text(key: string) {
    return this.disk().text(key)
  }
  stream(key: string) {
    return this.disk().stream(key)
  }
  exists(key: string) {
    return this.disk().exists(key)
  }
  stat(key: string) {
    return this.disk().stat(key)
  }
  delete(key: string) {
    return this.disk().delete(key)
  }
  list(prefix?: string) {
    return this.disk().list(prefix)
  }
  copy(from: string, to: string) {
    return this.disk().copy(from, to)
  }
  move(from: string, to: string) {
    return this.disk().move(from, to)
  }
  url(key: string) {
    return this.disk().url(key)
  }
  signedUrl(key: string, options: SignedUrlOptions) {
    return this.disk().signedUrl(key, options)
  }
  signedUploadUrl(key: string, options: UploadUrlOptions) {
    return this.disk().signedUploadUrl(key, options)
  }
  verifyUpload(key: string, rules: UploadRules) {
    return this.disk().verifyUpload(key, rules)
  }
}
