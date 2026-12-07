/**
 * @tsootr/core: application, container and `@inject`, service providers, the unit-of-work Context, config and env,
 * typed errors, Clock, Money, events, logger, i18n, and the Cache/Lock/RateLimiter/SessionStore/Tracer/Metrics
 * contracts.
 */

/** Re-exported: `v` and `ValidationError` for config/env.ts; `sniffType` and `parseSize` for @tsootr/storage. */
export { parseSize, sniffType, ValidationError, v } from '@tsootr/validation'
export { Application, type ApplicationOptions, sortProviders } from './application'
export { Clock, FakeClock } from './clock'
export {
  ArgSpec,
  type ArgsSpec,
  arg,
  COMMANDS,
  Command,
  type CommandClass,
  ConsoleIO,
  DESCRIBE,
  type DescribeSection,
  defineGenerator,
  flag,
  type GeneratedFile,
  kebab,
  type Names,
  names,
  parseArgs,
  UsageError,
} from './command'
export {
  type Config,
  type ConfigPath,
  type ConfigValue,
  defineConfig,
  defineEnv,
  EnvError,
  loadEnvFiles,
  parseEnvFile,
  secretKeys,
  type Typed,
} from './config'
export { Container, type Factory } from './container'
export { type Context, type ContextKind, createContext } from './context'
export {
  type AuthUser,
  type AuthUsers,
  Cache,
  Lock,
  type LockHandle,
  LockTimeoutError,
  MemoryCache,
  MemoryLock,
  MemoryPubSub,
  MemoryRateLimiter,
  MemorySessionStore,
  PubSub,
  type PubSubHandler,
  parseRate,
  type RateLimit,
  RateLimiter,
  type RateLimitResult,
  type SessionData,
  SessionStore,
  type SignedInUser,
} from './contracts'
export { type Duration, parseDuration } from './duration'
export { Encrypter, hmac, parseKeys, safeEqual } from './encrypter'
export {
  AppError,
  BadRequestError,
  BindingNotFoundError,
  CircularDependencyError,
  ConflictError,
  errorText,
  ForbiddenError,
  HttpError,
  NotFoundError,
  ProviderError,
  ScopeViolationError,
  TooManyRequestsError,
  TsootrError,
  UnauthorizedError,
} from './errors'
export {
  type AnyEventClass,
  Event,
  EventBus,
  type EventClass,
  type EventHandler,
  type EventInstance,
  type ListenerClass,
  type ListenerOptions,
  type QueuedListenerDispatcher,
} from './events'
export { HEALTH_CHECKS, type HealthCheck, healthCheck } from './health'
export { formatDate, formatMoney, type I18nConfig, Translator } from './i18n'
export { inject, type Lifetime } from './inject'
export {
  Instrumentation,
  type Observation,
  type ObservationBatch,
  type ObservationKind,
} from './instrumentation'
export {
  type DeliveryOptions,
  DiscordSink,
  formatAlert,
  type LogBatch,
  type LogEntry,
  type LogSink,
  SlackSink,
} from './log-sinks'
export {
  DEFAULT_REDACT,
  type LogFields,
  type LogFormat,
  Logger,
  type LoggerOptions,
  type LogLevel,
  type LogTarget,
  type RemoteTarget,
} from './logger'
export {
  defineModule,
  fromModules,
  type ModuleDefinition,
  type ModuleFile,
  type ModuleRoles,
  moduleFiles,
  moduleNames,
} from './modules'
export { Money, minorDigits } from './money'
export { type ProviderClass, type ProviderHooks, ServiceProvider } from './provider'
export { type StateChange, type StateHook, type StateMachine, type StatesOptions, states } from './states'
export {
  type Attributes,
  BasicMetrics,
  BasicTracer,
  DEFAULT_BUCKETS,
  type MetricPoint,
  Metrics,
  NoopMetrics,
  NoopTracer,
  parseTraceparent,
  RecordedSpan,
  type Span,
  type SpanKind,
  type SpanOptions,
  Tracer,
} from './telemetry'
export { type Class, InjectionToken, type Resolved, type Token, token } from './token'
