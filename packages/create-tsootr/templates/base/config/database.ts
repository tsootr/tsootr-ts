import type { DatabaseConfig } from '@tsootr/database'
import type { Env } from './env'

/** PostgreSQL: the connection and its pool. */
export default (env: Env) => ({ url: env.DATABASE_URL, pool: { max: env.DATABASE_POOL_MAX } }) satisfies DatabaseConfig
