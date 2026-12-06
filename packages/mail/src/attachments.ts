import { basename } from 'node:path'
import { TsootrError } from '@tsootr/core'
import { type Attachment, typeOfName } from './message'

/** Overrides for a file read into an attachment. `cid` makes it an inline image. */
export type AttachmentOptions = { name?: string; type?: string; cid?: string }

/** Anything that reads a file by key: a `@tsootr/storage` disk is one. */
export type ReadableDisk = { get(key: string): Promise<Uint8Array> }

const build = (path: string, content: Uint8Array, options: AttachmentOptions): Attachment => {
  const name = options.name ?? basename(path)
  return { name, content, type: options.type ?? typeOfName(name), ...(options.cid ? { cid: options.cid } : {}) }
}

/**
 * A file on this machine, as an attachment: `await fileAttachment('storage/invoices/0042.pdf')`. Its name and type
 * come from the path unless given.
 */
export async function fileAttachment(path: string, options: AttachmentOptions = {}): Promise<Attachment> {
  const file = Bun.file(path)
  if (!(await file.exists())) throw new TsootrError('mail.attachment_missing', `No file to attach at ${path}`)
  return build(path, new Uint8Array(await file.arrayBuffer()), options)
}

/** A file on a storage disk, as an attachment: `await diskAttachment(disk, 'invoices/0042.pdf')`. */
export async function diskAttachment(
  disk: ReadableDisk,
  key: string,
  options: AttachmentOptions = {},
): Promise<Attachment> {
  return build(key, await disk.get(key), options)
}
