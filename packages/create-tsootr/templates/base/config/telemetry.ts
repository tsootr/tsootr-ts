import type { TelemetryConfig } from '@tsootr/telemetry'
import type { Env } from './env'

/** Traces, metrics and logs: exported when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. */
export default (env: Env) =>
  ({
    process: env.TSOOTR_PROCESS,
    otlp: env.OTEL_EXPORTER_OTLP_ENDPOINT ? { endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT } : false,
  }) satisfies TelemetryConfig
