# @tsootr/core

The application, the container with `@inject`, service providers, the unit-of-work `Context` (RFC 0001), config
and env, typed errors, `Clock`, `Money`, state machines (`states()`), events, the logger, i18n, and the
`Cache`/`Lock`/`RateLimiter`/`SessionStore` contracts with in-memory drivers.

```ts
import { Application, createContext, inject, ServiceProvider } from '@tsootr/core'

abstract class PaymentGateway {
  abstract createHold(input: HoldInput): Promise<Hold>
}

@inject(BookingRepository, PaymentGateway)            // checked against the constructor by tsc
export class EscrowService {
  constructor(private bookings: BookingRepository, private gateway: PaymentGateway) {}
}

export class PaymentServiceProvider extends ServiceProvider {
  static dependsOn = [DatabaseProvider]
  register() {
    this.app.singleton(PaymentGateway, MangopayGateway)
  }
}

const app = await new Application({ root: import.meta.dir }).useProviders([DatabaseProvider, PaymentServiceProvider]).start()
const ctx = createContext(app, { kind: 'command' })
const escrow = ctx.get(EscrowService)
```

- Full reference: [api.md](./api.md)
- Spec: [RFC 0001 Lifecycle](../../../../spec/rfcs/0001-lifecycle.md), [RFC 0003 Config & env](../../../../spec/rfcs/0003-config-env.md)
