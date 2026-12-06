import { ForbiddenError } from '@tsootr/core'
import type { HttpContext } from './context'

/**
 * One class per request: `r.post('/login', LoginHandler)`. The kernel runs `authorize()`, then `validate()`, then
 * `handle(ctx, input)` with what `validate()` returned; an error from one stops the rest. Built by the container
 * (`@inject(...)` for dependencies), like a controller.
 *
 * ```ts
 * @inject()
 * export class LoginHandler extends RequestHandler<v.infer<typeof Login>> {
 *   authorize({ auth }: HttpContext) { if (auth.check()) throw new ForbiddenError('auth.signed_in') }
 *   validate({ request }: HttpContext) { return request.validate(Login) }
 *   async handle({ auth }: HttpContext, input: v.infer<typeof Login>) { … }
 * }
 * ```
 *
 * A live-validation request (`X-Tsootr-Validate`) runs `authorize()` and `validate()` for the asked fields and never
 * `handle()`: the route needs no `.validates()`.
 */
export abstract class RequestHandler<Input = unknown> {
  /** May this request go on? Throw (`UnauthorizedError` 401, `ForbiddenError` 403, …) to refuse; `false` is a 403. */
  abstract authorize(ctx: HttpContext): void | boolean | Promise<void | boolean>
  /** The input, parsed and checked: usually `return ctx.request.validate(Schema)` (a `ValidationError`, 422). */
  abstract validate(ctx: HttpContext): Input | Promise<Input>
  /** The action, once `authorize()` and `validate()` passed: returns anything a route may return. */
  abstract handle(ctx: HttpContext, input: Input): unknown
}

/** Is this route action a `RequestHandler` class? */
export const isHandlerClass = (action: unknown): action is abstract new (...args: never[]) => RequestHandler =>
  typeof action === 'function' && action.prototype instanceof RequestHandler

/** `authorize()`, where `false` means 403. */
export async function authorizeHandler(handler: RequestHandler, ctx: HttpContext): Promise<void> {
  if ((await handler.authorize(ctx)) === false) throw new ForbiddenError('auth.forbidden')
}
