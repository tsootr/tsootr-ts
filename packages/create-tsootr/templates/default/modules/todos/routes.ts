import { routes } from '@tsootr/http'
import { addTodo, CreateTodo, deleteTodo, listTodos, showTodo, todosPage, UpdateTodo } from './handlers'

/** The web pages, in the `web` group: sessions, CSRF, flash messages. */
const pages = routes('/', (r) => {
  r.get('/', todosPage).name('todos.page')
  r.post('/', addTodo).name('todos.add')
})

/** A JSON API, in the `api` group: no session or CSRF, so `curl` and other servers can call it. */
const api = routes(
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

export default [pages, api]
