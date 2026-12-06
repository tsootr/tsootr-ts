import { schedule } from '@tsootr/queue'
import { queueDueReminders } from './jobs'

/** Run by the `scheduler` process of tsootr.toml (`tsootr schedule:run`). */
export default schedule((s) => {
  s.job(queueDueReminders).dailyAt('08:00')
})
