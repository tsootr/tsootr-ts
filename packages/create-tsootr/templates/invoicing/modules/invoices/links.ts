import type { Application } from '@tsootr/core'
import { route } from '@tsootr/http'

/** The link the customer gets: signed, so it works without an account and cannot be guessed or altered. */
export const publicUrl = (app: Application, id: string) =>
  route(app, 'invoices.public', { id }, { signed: true, expiresIn: '180d' })
