import { ServiceProvider, token } from '@tsootr/core'

/** Bound nowhere, on purpose: `lifecycle.missing_binding`. */
export const MISSING = token<unknown>('conformance.missing')
/** Needs MISSING, so resolving it fails with the chain `conformance.service` → `conformance.missing`. */
export const SERVICE = token<{ dependency: unknown }>('conformance.service')

export class ConformanceProvider extends ServiceProvider {
  register() {
    this.app.singleton(SERVICE, (c) => ({ dependency: c.resolve(MISSING) }))
  }
}
