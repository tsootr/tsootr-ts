import { Clock, v } from '@tsootr/core'
import { Mailer } from '@tsootr/mail'
import { defineJob, Queue } from '@tsootr/queue'
import { todoDue } from './mail'
import { TodoRepository } from './repositories'

/** Mail the reminder of one todo, then mark it reminded. Retried on failure, so a mail server outage is fine. */
export const sendReminder = defineJob({
  name: 'todos.send_reminder',
  payload: v.object({ todoId: v.string() }),
  async handle(ctx, { todoId }) {
    const todo = await ctx.get(TodoRepository).find(todoId)
    if (!todo || todo.done || todo.remindedAt) return
    const to = ctx.app.config<string>('todos.remindersTo')
    await ctx.get(Mailer).send(todoDue, { todo }, { to })
    await ctx.get(TodoRepository).update(todo.id, { remindedAt: ctx.get(Clock).now() })
  },
})

/** Find the todos due today and queue one reminder each (run by the schedule). */
export const queueDueReminders = defineJob({
  name: 'todos.queue_due_reminders',
  async handle(ctx) {
    const today = ctx.get(Clock).now().toISOString().slice(0, 10)
    for (const todo of await ctx.get(TodoRepository).dueWithoutReminder(today))
      await ctx.get(Queue).dispatch(sendReminder, { todoId: todo.id }, { uniqueKey: `todos.reminder:${todo.id}` })
  },
})
