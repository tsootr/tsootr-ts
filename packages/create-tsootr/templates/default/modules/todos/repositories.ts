import { isNull, lte, Repository } from '@tsootr/database'
import { type Todo, todos } from './tables'

/** Queries on `todos`. The Database comes from `Repository(todos)`, so nothing else is injected. */
export class TodoRepository extends Repository(todos) {
  /** Open todos due on or before `day` (`YYYY-MM-DD`) that have not been reminded yet. */
  dueWithoutReminder(day: string): Promise<Todo[]> {
    return this.where({ done: false, dueOn: lte(day), remindedAt: isNull() })
      .orderBy('dueOn')
      .all()
  }
}
