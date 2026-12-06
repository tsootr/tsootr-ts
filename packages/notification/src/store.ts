// Loaded only when @tsootr/database is installed (an optional peer): see NotificationProvider.boot().
import { join } from 'node:path'
// @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
import { addMigrations, type Database, sql } from '@tsootr/database'
import type { Delivery, DeliveryStatus, InboxItem, NotificationStore } from './notifier'

/** Register the notification tables' migration (module `notification`). */
export function registerMigrations(): void {
  addMigrations(join(import.meta.dir, '../migrations'), 'notification')
}

/** Delivery records and the inbox in Postgres; writes join the caller's transaction. */
export class DatabaseNotificationStore implements NotificationStore {
  constructor(private readonly db: Database) {}

  async notify(d: Delivery): Promise<void> {
    await this.db.exec(sql`
      insert into tsootr_notifications (id, recipient_id, type, data)
      values (${d.id}, ${d.recipientId ?? d.route}, ${d.type}, ${sql.json(d.message ?? null)}::jsonb)`)
  }

  async record(d: Delivery, status: DeliveryStatus): Promise<void> {
    await this.db.exec(sql`
      insert into tsootr_notification_deliveries (id, recipient_id, type, channel, route, status, message)
      values (${d.id}, ${d.recipientId ?? null}, ${d.type}, ${d.channel}, ${d.route}, ${status},
              ${sql.json(d.message ?? null)}::jsonb)`)
  }

  async mark(id: string, status: DeliveryStatus, details: { error?: string; providerId?: string } = {}): Promise<void> {
    // a worker settles a delivery on its own, outside any request transaction
    await this.db.withoutTransaction(() =>
      this.db.exec(sql`
        update tsootr_notification_deliveries
        set status = ${status}, error = ${details.error ?? null}, provider_id = ${details.providerId ?? null},
            updated_at = now()
        where id = ${id}`),
    )
  }

  async inbox(recipientId: string, options: { unread?: boolean; limit?: number } = {}): Promise<InboxItem[]> {
    return this.db.many<InboxItem>(sql`
      select id, type, data, read_at, created_at from tsootr_notifications
      where recipient_id = ${recipientId} ${options.unread ? sql`and read_at is null` : sql.empty}
      order by created_at desc, id desc limit ${options.limit ?? 50}`)
  }

  async markRead(recipientId: string, ids: readonly string[] | 'all'): Promise<number> {
    if (ids !== 'all' && !ids.length) return 0
    const which = ids === 'all' ? sql.empty : sql`and id in (${sql.join(ids)})`
    return this.db.exec(sql`
      update tsootr_notifications set read_at = now()
      where recipient_id = ${recipientId} and read_at is null ${which}`)
  }
}
