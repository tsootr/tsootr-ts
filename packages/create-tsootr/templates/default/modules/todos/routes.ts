import { routes } from '@tsootr/http'
import { CreateTodo, deleteTodo, listTodos, showTodo, UpdateTodo } from './handlers'

/** A JSON API, in the `api` group: no session or CSRF, so `curl` and other servers can call it. */
export default routes(
  '/todos',
  (r) => {
    r.get('/', listTodos).name('todos.index')
    r.post('/', CreateTodo).name('todos.create')
    r.get('/:id', showTodo).name('todos.show')
    r.patch('/:id', UpdateTodo).name('todos.update')
    r.delete('/:id', deleteTodo).name('todos.delete')
  },
  { group: 'api' },
)
