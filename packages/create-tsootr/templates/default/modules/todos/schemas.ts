import { v } from '@tsootr/core'

/** The body of `POST /todos`. `dueOn` is a calendar date: `2027-03-01`. */
export const CreateTodoInput = v.object({
  title: v.string().trim().min(1).max(200),
  dueOn: v.date().optional(),
})

/** The body of `PATCH /todos/:id`: any field of a todo. */
export const UpdateTodoInput = v
  .object({
    title: v.string().trim().min(1).max(200),
    dueOn: v.date().nullable(),
    done: v.boolean(),
  })
  .partial()

export type CreateTodoInput = v.infer<typeof CreateTodoInput>
export type UpdateTodoInput = v.infer<typeof UpdateTodoInput>
