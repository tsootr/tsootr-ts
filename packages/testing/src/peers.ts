/**
 * The optional peers this package uses, as types. An app type-checks this package's source with its own, and need
 * not install every peer: under `@ts-ignore`, a type is the real one when its peer is installed and `any` when it
 * is not. The modules themselves are loaded by name (`peer()`, `maybePeer()`), which TypeScript does not resolve.
 * scripts/check-graph.ts keeps optional peers out of the other files.
 */

// @ts-ignore: optional peer
export type AuthModule = typeof import('@tsootr/auth')
// @ts-ignore: optional peer
export type DatabaseModule = typeof import('@tsootr/database')
// @ts-ignore: optional peer
export type Database = import('@tsootr/database').Database
// @ts-ignore: optional peer
export type HttpModule = typeof import('@tsootr/http')
// @ts-ignore: optional peer
export type MailModule = typeof import('@tsootr/mail')
// @ts-ignore: optional peer
export type MailFake = import('@tsootr/mail').MailFake
// @ts-ignore: optional peer
export type NotificationModule = typeof import('@tsootr/notification')
// @ts-ignore: optional peer
export type NotificationFake = import('@tsootr/notification').NotificationFake
// @ts-ignore: optional peer
export type QueueModule = typeof import('@tsootr/queue')
// @ts-ignore: optional peer
export type QueueFake = import('@tsootr/queue').QueueFake
// @ts-ignore: optional peer
export type JobContext = import('@tsootr/queue').JobContext
// @ts-ignore: optional peer
export type JobDefinition<P> = import('@tsootr/queue').JobDefinition<P>
// @ts-ignore: optional peer
export type ScheduleRun = import('@tsootr/queue').ScheduleRun
// @ts-ignore: optional peer
export type StorageModule = typeof import('@tsootr/storage')
// @ts-ignore: optional peer
export type StorageFake = import('@tsootr/storage').StorageFake
// @ts-ignore: optional peer
export type VueModule = typeof import('@tsootr/vue')

/** An optional peer, imported by name; a clear error when it is not installed. */
export async function peer<M>(name: string): Promise<M> {
  try {
    return (await import(name)) as M
  } catch (error) {
    throw new Error(`testApp(): this needs ${name}, which is not installed`, { cause: error })
  }
}

/** An optional peer, imported by name, or `undefined` when it is not installed. */
export const maybePeer = <M>(name: string): Promise<M | undefined> =>
  import(name).then(
    (m) => m as M,
    () => undefined,
  )
