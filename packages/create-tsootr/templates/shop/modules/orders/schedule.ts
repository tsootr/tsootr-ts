import { schedule } from '@tsootr/queue'
import { cancelUnpaidOrders } from './jobs'

/** Run by the `scheduler` process of tsootr.toml (`tsootr schedule:run`). */
export default schedule((s) => {
  s.job(cancelUnpaidOrders).hourly()
})
