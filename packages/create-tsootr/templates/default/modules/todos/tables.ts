import { boolean, date, id, type NewRow, type Row, table, text, timestamp, timestamps } from '@tsootr/database'

/** The `todos` table: its columns, as the migration in `migrations/` creates them. */
export const todos = table('todos', {
  id: id(),
  title: text(),
  done: boolean().default(false),
  dueOn: date().nullable(),
  remindedAt: timestamp().nullable(),
  ...timestamps(),
})

export type Todo = Row<typeof todos>
export type NewTodo = NewRow<typeof todos>
