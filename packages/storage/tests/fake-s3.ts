/**
 * Enough of the S3 API for `Bun.s3` (path-style): PUT, GET (with `response-content-disposition`), HEAD, DELETE and
 * ListObjectsV2. Signatures are not checked: real-service behaviour is covered by the `S3_ENDPOINT` suite.
 */
export function fakeS3() {
  const objects = new Map<string, { body: Uint8Array<ArrayBuffer>; type: string }>()
  const xml = (body: string, status = 200) =>
    new Response(body, { status, headers: { 'content-type': 'application/xml' } })
  const notFound = () =>
    xml('<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>Not found</Message></Error>', 404)
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const [, bucket, ...rest] = url.pathname.split('/')
      const key = decodeURIComponent(rest.join('/'))
      if (!key && req.method === 'GET') {
        const prefix = url.searchParams.get('prefix') ?? ''
        const after = url.searchParams.get('start-after') ?? ''
        const max = Number(url.searchParams.get('max-keys') ?? 1000)
        const all = [...objects.keys()].filter((k) => k.startsWith(prefix) && k > after).sort()
        const page = all.slice(0, max)
        const contents = page
          .map((k) => `<Contents><Key>${esc(k)}</Key><Size>${objects.get(k)?.body.byteLength}</Size></Contents>`)
          .join('')
        return xml(
          `<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><Prefix>${esc(prefix)}</Prefix>` +
            `<KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys>` +
            `<IsTruncated>${all.length > page.length}</IsTruncated>${contents}</ListBucketResult>`,
        )
      }
      const object = objects.get(key)
      switch (req.method) {
        case 'PUT':
          objects.set(key, {
            body: new Uint8Array(await req.arrayBuffer()),
            type: req.headers.get('content-type') ?? 'application/octet-stream',
          })
          return new Response(null, { status: 200, headers: { etag: '"1"' } })
        case 'DELETE':
          objects.delete(key)
          return new Response(null, { status: 204 })
        case 'HEAD':
        case 'GET': {
          if (!object) return req.method === 'HEAD' ? new Response(null, { status: 404 }) : notFound()
          const disposition = url.searchParams.get('response-content-disposition')
          return new Response(req.method === 'HEAD' ? null : object.body, {
            headers: {
              'content-type': object.type,
              'content-length': String(object.body.byteLength),
              etag: '"1"',
              'last-modified': new Date().toUTCString(),
              ...(disposition ? { 'content-disposition': disposition } : {}),
            },
          })
        }
        default:
          return new Response(null, { status: 405 })
      }
    },
  })
  return {
    objects,
    config: {
      endpoint: `http://localhost:${server.port}`,
      bucket: 'tsootr',
      accessKeyId: 'test',
      secretAccessKey: 'test-secret',
      region: 'us-east-1',
    },
    stop: () => server.stop(true),
  }
}
