import { type SqlFragment, sql } from './sql'

/** A condition on one column, built by the operator helpers below. */
export class Op<T = unknown> {
  declare readonly _type: T
  constructor(readonly render: (column: unknown) => SqlFragment<unknown>) {}
}

/** Equal to the value (a plain value in a where object does the same). */
export const eq = <T>(v: T) => new Op<T>((c) => sql`${c} = ${v}`)
/** Not equal to the value. */
export const ne = <T>(v: T) => new Op<T>((c) => sql`${c} <> ${v}`)
/** Greater than the value. */
export const gt = <T>(v: T) => new Op<T>((c) => sql`${c} > ${v}`)
/** Greater than or equal to the value. */
export const gte = <T>(v: T) => new Op<T>((c) => sql`${c} >= ${v}`)
/** Less than the value. */
export const lt = <T>(v: T) => new Op<T>((c) => sql`${c} < ${v}`)
/** Less than or equal to the value. */
export const lte = <T>(v: T) => new Op<T>((c) => sql`${c} <= ${v}`)
/** Between two values, both included. */
export const between = <T>(from: T, to: T) => new Op<T>((c) => sql`${c} between ${from} and ${to}`)
/** One of the values (`in (…)`). An empty list matches nothing, instead of being a syntax error. */
export const inList = <T>(values: readonly T[]) =>
  new Op<T>((c) => (values.length ? sql`${c} in (${sql.join(values)})` : sql`false`))
/** None of the values (`not in (…)`). An empty list matches everything. */
export const notInList = <T>(values: readonly T[]) =>
  new Op<T>((c) => (values.length ? sql`${c} not in (${sql.join(values)})` : sql`true`))

/** Options of `like()` and `notLike()`. */
export type LikeOptions = {
  /** Match whatever the letters' case (PostgreSQL's `ilike`). Default false. */
  ignoreCase?: boolean
}

/**
 * Matches a pattern, where `%` is any text and `_` any one character: `like('INV-%')`,
 * `like('%acme%', { ignoreCase: true })`. Escape `%`, `_` and `\` in text a visitor typed.
 */
export const like = (pattern: string, options: LikeOptions = {}) =>
  new Op<string>((c) => (options.ignoreCase ? sql`${c} ilike ${pattern}` : sql`${c} like ${pattern}`))
/** Does not match the pattern; the same options as `like()`. */
export const notLike = (pattern: string, options: LikeOptions = {}) =>
  new Op<string>((c) => (options.ignoreCase ? sql`${c} not ilike ${pattern}` : sql`${c} not like ${pattern}`))

/** Is null (a `null` value in a where object does the same). */
// biome-ignore lint/suspicious/noExplicitAny: matches any column type
export const isNull = () => new Op<any>((c) => sql`${c} is null`)
/** Is not null. */
// biome-ignore lint/suspicious/noExplicitAny: matches any column type
export const isNotNull = () => new Op<any>((c) => sql`${c} is not null`)
/** The opposite of an operator: `not(between(1, 5))`. */
export const not = <T>(op: Op<T>) => new Op<T>((c) => sql`not (${op.render(c)})`)
