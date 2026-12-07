import type { SignedInUser } from '@tsootr/core'
import type { Auth } from './auth'

declare module '@tsootr/http' {
  interface HttpContext {
    /** Who is making the request (loaded by `authenticate()`, in the web and api groups). */
    auth: Auth
    /** The signed-in user, or null (with several kinds of users: any of them; `ctx.auth.kind` tells which). */
    user: SignedInUser | null
  }
}
