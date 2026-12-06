import { inject } from '@tsootr/core'
import { type HttpContext, json, noContent, RequestHandler } from '@tsootr/http'
import { TodoRepository } from './repositories'
import { CreateTodoInput, UpdateTodoInput } from './schemas'

/** `GET /todos?page=2`: the todos, newest first, 20 per page. */
export async function listTodos({ get, request }: HttpContext) {
  return get(TodoRepository).paginate({ page: Number(request.query('page') ?? 1), orderBy: 'createdAt', dir: 'desc' })
}

/** `GET /todos/:id`: one todo, or a 404 problem. */
export async function showTodo({ get, params }: HttpContext) {
  return get(TodoRepository).findOrFail(params.id)
}

/** `POST /todos`: create a todo (201). Invalid input is a 422 problem listing each field's errors. */
@inject(TodoRepository)
export class CreateTodo extends RequestHandler<CreateTodoInput> {
  constructor(private readonly todos: TodoRepository) {
    super()
  }
  authorize() {}
  validate({ request }: HttpContext) {
    return request.validate(CreateTodoInput)
  }
  async handle(_ctx: HttpContext, input: CreateTodoInput) {
    return json(await this.todos.create({ title: input.title, dueOn: input.dueOn ?? null }), { status: 201 })
  }
}

/** `PATCH /todos/:id`: change some fields of a todo. */
@inject(TodoRepository)
export class UpdateTodo extends RequestHandler<UpdateTodoInput> {
  constructor(private readonly todos: TodoRepository) {
    super()
  }
  authorize() {}
  validate({ request }: HttpContext) {
    return request.validate(UpdateTodoInput)
  }
  async handle({ params }: HttpContext, input: UpdateTodoInput) {
    return this.todos.update(params.id, input)
  }
}

/** `DELETE /todos/:id` (204). */
export async function deleteTodo({ get, params }: HttpContext) {
  await get(TodoRepository).findOrFail(params.id)
  await get(TodoRepository).delete(params.id)
  return noContent()
}
