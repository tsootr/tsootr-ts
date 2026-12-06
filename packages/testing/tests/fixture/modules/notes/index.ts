import { auth, authenticate } from '@tsootr/auth'
import { Clock, defineModule, Event, EventBus, v } from '@tsootr/core'
import { Database, factory, id, Repository, sql, table, text, timestamp, uuid } from '@tsootr/database'
import { type HttpContext, json, redirect, routes } from '@tsootr/http'
import { defineMail, html, Mailer } from '@tsootr/mail'
import { defineJob, Queue, schedule } from '@tsootr/queue'

export const users = table('users', {
  id: id(),
  name: text(),
  email: text().nullable(),
  phone: text().nullable(),
  passwordHash: text().nullable(),
  role: text().default('member'),
})
export class UserRepository extends Repository(users) {}

export const notesTable = table('notes', { id: id(), userId: uuid().nullable(), title: text(), createdAt: timestamp() })
export const NoteFactory = factory(notesTable, ({ seq, clock }) => ({ title: `Note ${seq}`, createdAt: clock.now() }))

export class NoteCreated extends Event<{ title: string }>('notes.created') {}
export const indexNote = defineJob({ name: 'notes.index', payload: v.object({ title: v.string() }), handle() {} })
export const noteCreatedMail = defineMail({
  name: 'notes.created',
  build: (_ctx, { title }: { title: string }) => ({ subject: `New note: ${title}`, html: html`<p>${title}</p>` }),
})
/** Every day at 08:00: counts the notes (enough to see the schedule run). */
export const digest = defineJob({ name: 'notes.digest', handle() {} })

const NewNote = v.object({ title: v.string().min(3) })

async function createNote(ctx: HttpContext) {
  const { title } = await ctx.request.validate(NewNote)
  await ctx.get(Database).exec(sql`insert into notes (id, user_id, title, created_at)
    values (${Bun.randomUUIDv7()}, ${ctx.auth.check() ? ctx.auth.user().id : null}, ${title}, ${ctx.get(Clock).now()})`)
  await ctx.get(EventBus).emit(NoteCreated, { title })
  await ctx.get(Queue).dispatch(indexNote, { title })
  await ctx.get(Mailer).send(noteCreatedMail, { title }, { to: 'owner@notes.test' })
  if (ctx.request.wantsJson()) return json({ title }, { status: 201 })
  return redirect().to('/notes').with('success', 'Note created.')
}

export const notes = defineModule({
  name: 'notes',
  routes: routes('/', (r) => {
    r.group({ middleware: [authenticate()] }, (r) => {
      r.get('/notes', async (ctx) => ({
        notes: await ctx.get(Database).many(sql`select title from notes order by title`),
      }))
      r.post('/notes', createNote).validates(NewNote)
      r.get('/time', (ctx) => ({ now: ctx.get(Clock).now().toISOString() }))
      r.get('/me', (ctx) => ({ name: ctx.auth.user().name })).middleware(auth())
      r.post('/counter', (ctx) => {
        const n = (ctx.session.get<number>('n') ?? 0) + 1
        ctx.session.put('n', n)
        return { n }
      })
    })
  }),
  jobs: [indexNote, digest],
  schedule: schedule((s) => s.job(digest).dailyAt('08:00')),
})
