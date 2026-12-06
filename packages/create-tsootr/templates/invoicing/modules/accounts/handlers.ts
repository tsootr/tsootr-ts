import { type HttpContext, redirect } from '@tsootr/http'
import { ValidationError } from '@tsootr/validation'
import { view } from '@tsootr/vue'
import { LoginInput } from './schemas'
import LoginPage from './views/login.vue'

/** `GET /login`. */
export function showLogin() {
  return view(LoginPage)
}

/**
 * `POST /login`: sign in, then go where the user was going. Wrong details get one message for both fields, so the
 * page does not tell which emails have an account; attempts are throttled by @tsootr/auth.
 */
export async function login({ auth, request }: HttpContext) {
  const { email, password } = await request.validate(LoginInput)
  if (!(await auth.attempt(email, password)))
    throw new ValidationError({ email: 'These details do not match an account' })
  return redirect().intended('/')
}

/** `POST /logout`. */
export async function logout({ auth }: HttpContext) {
  await auth.logout()
  return redirect().route('login')
}
