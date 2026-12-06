import { auth, guest } from '@tsootr/auth'
import { routes } from '@tsootr/http'
import { login, logout, showLogin } from './handlers'

/** Signing in and out, in the `web` group. Pages of other modules send guests to the `login` route. */
export default routes('/', (r) => {
  r.get('/login', showLogin).name('login').middleware(guest())
  r.post('/login', login).name('login.attempt').middleware(guest())
  r.post('/logout', logout).name('logout').middleware(auth())
})
