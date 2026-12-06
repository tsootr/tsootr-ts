# @tsootr/telemetry

Traces, metrics and logs for every kernel, in OpenTelemetry's formats.

The kit's packages report through core's `Tracer` and `Metrics`, which do nothing by default. This package binds
recording versions of both and exports to any OpenTelemetry collector over OTLP/HTTP: Grafana, Honeycomb, Datadog,
SigNoz or Tsootr Cloud. It also serves `/metrics` for Prometheus.

```ts
// config/telemetry.ts, listed in config/index.ts: the standard OTEL_* variables (RFC 0003), through config/env.ts
export default (env: Env) => ({
  serviceName: env.OTEL_SERVICE_NAME,
  process: env.TSOOTR_PROCESS,                 // web | worker | …, as in tsootr.toml
  sampleRate: 0.2,                             // 20% of new traces; failed requests are always kept
  otlp: { endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT, headers: env.OTEL_EXPORTER_OTLP_HEADERS, logs: 'warn' },
  metrics: { token: env.METRICS_TOKEN },       // GET /metrics with a Bearer token (default: loopback only)
}) satisfies TelemetryConfig

// providers: list TelemetryProvider first, so it shuts down last and flushes what the others recorded
```

**What is recorded:**

| Source | Spans | Metrics |
|---|---|---|
| `@tsootr/http` | `GET /invoices/:id` (server). Continues an incoming `traceparent` | `http.server.request.duration` |
| `@tsootr/database` | One per query (client) | `db.client.operation.duration` |
| `@tsootr/queue` | `publish <job>` (producer). The trace context goes into the envelope (RFC 0006 §7) | `messaging.process.duration` (queue, job, outcome) |
| `@tsootr/queue` | `process <job>` (consumer), joining the dispatcher's trace | `tsootr.queue.depth` and `tsootr.queue.oldest.age` per queue, for autoscaling and alerts |
| This package | | `process.memory.usage`, `process.uptime` |

**Logs** carry the trace and span ids. With `otlp.logs` set, they are exported too, from the level given (`true` means `info`).

| Option | |
|---|---|
| `serviceName`, `serviceVersion`, `process` | Resource attributes, alongside `deployment.environment.name` (`app.env`) and `service.instance.id` |
| `sampleRate` | 0–1, the share of new traces exported. A continued trace follows its caller's decision. A failed span is always exported |
| `otlp` | `{ endpoint, headers, batchSize, flushMs, intervalMs, timeoutMs, maxQueue, traces, metrics, logs }`, or `false`. Without an endpoint, nothing is exported |
| `metrics` | `{ path, token, allow }`, or `false`. `allow` lists addresses or IPv4 ranges (`10.0.0.0/8`) |

**Failures:**
- Exporting never throws into the app. A failure is written to stderr at most once a minute.
- While the collector is unreachable, at most `maxQueue` spans and log lines are kept, and the oldest are dropped first.
- `Telemetry.flush()` sends whatever is queued right away, for tests and the end of a script.

**Metric units:** names whose last segment is `duration`, `age` or `uptime` are in seconds. Prometheus names get `_seconds`, as in `http_server_request_duration_seconds`.
