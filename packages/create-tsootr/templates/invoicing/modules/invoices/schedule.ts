import { schedule } from '@tsootr/queue'
import { remindOverdue } from './jobs'

/** Run by the `scheduler` process of tsootr.toml (`tsootr schedule:run`), at 08:00 in the app's time zone. */
export default schedule((s) => {
  s.job(remindOverdue).dailyAt('08:00')
})
