import { defineMail, html } from '@tsootr/mail'
import type { Todo } from './tables'

/** The reminder for a todo that is due. Preview it with `tsootr mail:preview`. */
export const todoDue = defineMail({
  name: 'todos.due',
  build: (_ctx, { todo }: { todo: Pick<Todo, 'title' | 'dueOn'> }) => ({
    subject: `Due: ${todo.title}`,
    html: html`<p><strong>${todo.title}</strong> is due on ${todo.dueOn ?? 'today'}.</p>`,
  }),
  preview: () => ({ todo: { title: 'Send the March invoices', dueOn: '2027-03-01' } }),
})
