import { AppError, inject } from '@tsootr/core'
import { ErrorHandler } from '../../src'

export class PaymentDeclined extends AppError {
  constructor(readonly reason: string) {
    super('payments.declined', 'Payment declined', { status: 402 })
  }
}

/** An app's own page and JSON for one error, listed in `http.errorHandlers`. */
@inject()
export class PaymentDeclinedHandler extends ErrorHandler<PaymentDeclined> {
  static handles = [PaymentDeclined]
  html(error: PaymentDeclined) {
    return new Response(`<p>Declined: ${error.reason}</p>`, { status: 402, headers: { 'content-type': 'text/html' } })
  }
  json(error: PaymentDeclined) {
    return { code: 'payments.declined', reason: error.reason }
  }
}
