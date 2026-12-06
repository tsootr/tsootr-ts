import { defineModule } from '@tsootr/core'
import { broken, echo, flaky } from './jobs'
import { ConformanceProvider } from './provider'
import routes from './routes'

/** The `conformance` module: the endpoints and jobs of the suite's contract. Its migrations come from the suite. */
export const conformance = defineModule({
  name: 'conformance',
  routes,
  jobs: [echo, flaky, broken],
  providers: [ConformanceProvider],
})
