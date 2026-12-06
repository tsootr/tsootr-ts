import { Application } from '@tsootr/core'
import { DatabaseProvider } from '@tsootr/database'
import { HttpProvider } from '@tsootr/http'
import { MailProvider } from '@tsootr/mail'
import { QueueProvider } from '@tsootr/queue'
import { TelemetryProvider } from '@tsootr/telemetry'
import { configs } from './config'
import { modules } from './modules'

/**
 * Builds the app (RFC 0002). Every `tsootr` command and every test starts here; the command then picks what
 * runs: `serve` the HTTP server, `queue:work` a worker, `schedule:run` the scheduler.
 */
export function createApp() {
  return new Application({ root: import.meta.dir, modules, configs: configs() }).useProviders([
    TelemetryProvider,
    HttpProvider,
    DatabaseProvider,
    QueueProvider,
    MailProvider,
  ])
}
