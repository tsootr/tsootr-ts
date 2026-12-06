import { defineModule } from '@tsootr/core'
import { queueDueReminders, sendReminder } from './jobs'
import { todoDue } from './mail'
import routes from './routes'
import schedule from './schedule'

/** The todos module: what it adds to the app. Other modules use what this file exports, never its other files. */
export const todos = defineModule({
  name: 'todos',
  routes,
  jobs: [sendReminder, queueDueReminders],
  schedule,
  mails: [todoDue],
})

export { TodoRepository } from './repositories'
export type { Todo } from './tables'
