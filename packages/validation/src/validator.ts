import { ObjectSchema } from './composites'
import { type Issue, ValidationError } from './issue'
import { Schema } from './schema'
import type { StandardSchemaV1 } from './standard-schema'

/** Add an error from `Validator.after()`: `fail('email', 'validation.unique')`. */
export type Fail = (path: string, message: string, params?: Record<string, unknown>) => void

/**
 * What `after()` is told. `only`: during live validation, the fields being checked (`X-Tsootr-Validate`); `data` then
 * holds only the fields that passed, so guard field checks with `if (only && !only.includes('email')) return`.
 */
export type AfterInfo = { only?: string[] }

/** The optional hook a Validator subclass may define: runs after the schema passed, with the parsed data. */
export type AfterHook = (data: never, fail: Fail, info: AfterInfo) => void | Promise<void>

/** An issue on one of these fields (or nested under one). */
const within = (only: string[]) => (issue: Issue) => {
  const path = issue.path.join('.')
  return only.some((f) => path === f || path.startsWith(`${f}.`))
}

/**
 * A validator class, for validation that needs services (database checks) or custom messages. The container
 * builds it (constructor injection with `@inject(...)`), so it can use repositories.
 *
 * ```ts
 * @inject(OperatorRepository)
 * export class RegisterOperatorValidator extends Validator {
 *   constructor(private operators: OperatorRepository) { super() }
 *   schema = v.object({ email: v.email() })
 *   async after(data: v.infer<this['schema']>, fail: Fail) {
 *     if (await this.operators.existsBy({ email: data.email })) fail('email', 'validation.unique')
 *   }
 * }
 * ```
 */
export abstract class Validator {
  abstract readonly schema: Schema

  // `after(data, fail)` is an optional hook that subclasses may define. It is deliberately NOT declared here, so
  // that apps compiled with `noImplicitOverride` don't have to write `override after(...)`.

  /**
   * Parse with the schema, then run `after`. Throws `ValidationError` with every problem found.
   *
   * With `only` (live validation of some fields), issues of the other fields are ignored, and `after` runs as soon
   * as the asked fields pass: a server check such as "email already taken" is reported while the rest of the form is
   * still being filled. `after` then gets the fields that passed, and `{ only }`.
   */
  async validate(input: unknown, options: { only?: string[] } = {}): Promise<this['schema']['_output']> {
    const only = options.only
    let data: unknown
    let partial = false
    if (!only) data = await this.schema.parseAsync(input)
    else {
      try {
        data = await this.schema.parseAsync(input)
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error
        const mine = error.issues.filter(within(only))
        if (mine.length) throw new ValidationError(mine)
        data = await this.passingFields(input)
        partial = true
      }
    }
    const after = (this as { after?: AfterHook }).after
    if (typeof after !== 'function') return data
    const issues: Issue[] = []
    const fail: Fail = (path, message, params) => {
      issues.push({ path: path === '' ? [] : path.split('.'), code: 'custom', message, params })
    }
    if (partial) {
      // an after() written for the whole data may read a field that is not there yet: live validation is advice,
      // the submit runs it again with everything
      try {
        await after.call(this, data as never, fail, { only })
      } catch (error) {
        if (error instanceof ValidationError) throw error
        return data
      }
    } else await after.call(this, data as never, fail, only ? { only } : {})
    const reported = only ? issues.filter(within(only)) : issues
    if (reported.length) throw new ValidationError(reported)
    return data
  }

  /** For an object schema: each top-level field parsed on its own, keeping those that pass. */
  private async passingFields(input: unknown): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {}
    if (!(this.schema instanceof ObjectSchema) || typeof input !== 'object' || input === null) return out
    const values = input as Record<string, unknown>
    for (const [key, field] of Object.entries(this.schema.shape as Record<string, Schema>)) {
      try {
        out[key] = await field.parseAsync(values[key])
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error
      }
    }
    return out
  }
}

/** What `validate()` accepts: a tsootr schema, a Validator instance, or any Standard Schema (Zod, Valibot, …). */
export type Validatable = Schema | Validator | StandardSchemaV1

/** The parsed type of a validatable. */
export type Output<T> =
  T extends Schema<infer O, unknown>
    ? O
    : T extends Validator
      ? T['schema']['_output']
      : T extends StandardSchemaV1
        ? StandardSchemaV1.InferOutput<T>
        : never

/**
 * Validate input against a schema, a Validator instance or a Standard Schema. Always async (file sniffing,
 * `after()` hooks). Used by `request.validate()`, job payloads and AI tool inputs.
 */
export async function validate<T extends Validatable>(
  target: T,
  input: unknown,
  options: { only?: string[] } = {},
): Promise<Output<T>> {
  if (target instanceof Schema) return (await target.parseAsync(input)) as Output<T>
  if (target instanceof Validator) return (await target.validate(input, options)) as Output<T>
  const result = await target['~standard'].validate(input)
  if (result.issues) {
    throw new ValidationError(
      result.issues.map((i) => ({
        path: (i.path ?? []).map((p) => {
          const key = typeof p === 'object' ? p.key : p
          return typeof key === 'number' ? key : String(key)
        }),
        code: 'custom',
        message: i.message,
      })),
    )
  }
  return result.value as Output<T>
}
