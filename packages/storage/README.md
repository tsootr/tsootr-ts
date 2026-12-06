# @tsootr/storage

Files on disks:
- **`local`:** a directory.
- **`s3`:** any S3-compatible service through `Bun.s3`. That covers Tsootr Storage, AWS S3, Cloudflare R2, MinIO and RustFS.
- **`memory`:** in memory, for tests and scratch work.

Uploaded files never go under `public/`. They are read back through a signed URL, or through the URL of a disk that a CDN serves.

```ts
// config/storage.ts, listed in config/index.ts: the S3_* variables of RFC 0003, through config/env.ts
export default (env: Env) => ({
  default: 'files',
  disks: {
    files: { driver: 's3', endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, region: env.S3_REGION,
             accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    assets: { driver: 's3', bucket: 'shop-assets', publicUrl: 'https://cdn.shop.example', /* … */ },
    local: { driver: 'local', root: 'storage/app' },
  },
}) satisfies StorageConfig

// a form upload: a generated name, the type sniffed from the bytes (never trust the client's)
const key = await ctx.get(Storage).putFile(`invoices/${invoice.id}`, file)
const url = await ctx.get(Storage).signedUrl(key, { expiresIn: '10m', download: 'Invoice.pdf' })

// a direct upload from the browser, so large files skip the app (and slow mobile links do not hold a request open)
const upload = await ctx.get(Storage).signedUploadUrl(`receipts/${id}.jpg`, { expiresIn: '15m', type: 'image/jpeg', maxSize: '5mb' })
// … the browser PUTs the file, then reports back:
await ctx.get(Storage).verifyUpload(`receipts/${id}.jpg`, { maxSize: '5mb', types: ['image/jpeg', 'image/png'] })
```

| | |
|---|---|
| `Storage` | Uses the default disk; `disk(name)` picks another. `names()` lists the disks |
| Reading | `get` (bytes), `text`, `stream`, `exists`, `stat` → `{ size, type }`. A missing key is `FileNotFoundError` (404) |
| Writing | `put(key, data, { type })`, `putFile(dir, file)` → `dir/<uuidv7>.<ext>`, `delete` (a missing key is fine), `copy`, `move` |
| `list(prefix)` | Keys under a prefix, sorted. S3 is read page by page |
| `signedUrl(key, { expiresIn, download? })` | A private link. S3 links are presigned by the service. Local-disk links are signed with the app key and served at `/_storage/:disk`, which needs `@tsootr/http` |
| `signedUploadUrl(key, { expiresIn, type, maxSize? })` → `{ url, method, headers }` | A link the browser uploads to directly. The type is part of the signature. Call `verifyUpload` afterwards |
| `verifyUpload(key, { maxSize?, types? })` | Checks the size and the type (sniffed from the bytes). A refused file is deleted, and the call throws `UploadRejectedError` (422) |
| `url(key)` | The plain URL on a disk that has a `publicUrl` (a CDN or a public bucket). Private disks throw `NotPublicError` |
| `installStorageFake(app)` | Swaps every disk for an in-memory one. `assertExists(key \| 'dir/')`, `assertMissing`, `keys(disk?)`. `app.restoreSwaps()` undoes it |

**Keys** are relative paths: no leading `/`, no `.` or `..` segments, no backslashes. Any other key throws `storage.bad_key`, so a file name a user typed can never escape the disk.
