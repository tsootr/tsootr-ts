import { expect, test } from 'bun:test'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { TodoFactory } from '../factories'
import { queueDueReminders, sendReminder } from '../jobs'
import { todoDue } from '../mail'

// the queue and the mailer are fakes: dispatches and mails are recorded, not sent
const t = testApp({ create: createApp, fakes: ['queue', 'mail'] })

test('at 08:00 the schedule queues a reminder for each todo due', async () => {
  t.clock.travelTo('2027-03-01T08:00:00Z')
  const due = await TodoFactory.create({ dueOn: '2027-03-01' })
  await TodoFactory.create({ dueOn: '2027-03-02' })
  await TodoFactory.create({ dueOn: '2027-02-28', done: true })

  expect((await t.runSchedule()).map((r) => r.name)).toEqual([queueDueReminders.name])
  await t.runJob(queueDueReminders)

  t.queue.assertDispatched(sendReminder, (p) => p.todoId === due.id)
  expect(t.queue.dispatched.filter((j) => j.name === sendReminder.name)).toHaveLength(1)
})

test('a reminder is mailed once', async () => {
  const todo = await TodoFactory.create({ title: 'Renew the licence', dueOn: '2027-03-01' })

  await t.runJob(sendReminder, { todoId: todo.id })
  await t.runJob(sendReminder, { todoId: todo.id })

  t.mail.assertSent(todoDue, (m) => m.subject === 'Due: Renew the licence')
  expect(t.mail.sent).toHaveLength(1)
})
