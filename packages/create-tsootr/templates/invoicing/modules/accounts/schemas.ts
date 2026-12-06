import { v } from '@tsootr/core'

/** The sign-in form. */
export const LoginInput = v.object({
  email: v.email(),
  password: v.string().min(1),
})
