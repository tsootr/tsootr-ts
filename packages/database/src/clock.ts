import { Clock } from '@tsootr/core'
import { currentContext } from '@tsootr/core/internal'

/**
 * The app's clock in the current unit of work (a request, a job, a test), else the system clock. Timestamps the
 * database package sets come from it, so a test that moves its clock moves `createdAt` and `updatedAt` too.
 */
export const currentClock = (): Clock => currentContext()?.app.resolve(Clock) ?? new Clock()
