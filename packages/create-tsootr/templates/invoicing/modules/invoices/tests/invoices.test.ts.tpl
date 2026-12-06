import { expect, test } from 'bun:test'
import { route } from '@tsootr/http'
import { testApp } from '@tsootr/testing'
import { createApp } from '../../../main'
import { UserFactory } from '../../accounts/factories'
import { CustomerFactory } from '../../customers/factories'
import { InvoiceFactory } from '../factories'
import { mailInvoice, remindOverdue } from '../jobs'
import { invoiceOverdue, invoiceSent } from '../mail'
import { InvoiceLineRepository, InvoiceRepository } from '../repositories'

const t = testApp({ create: createApp, fakes: ['queue', 'mail'] })

const signIn = async () => t.actingAs(await UserFactory.create())

test('a draft from the plain form: blank rows dropped, amounts exact', async () => {
  await signIn()
  const customer = await CustomerFactory.create()
  await t
    .post('/invoices')
    .form({
      customerId: customer.id,
      dueOn: '',
      lines: [
        { description: 'Logo design', quantity: 2, unitPrice: '1500.50' },
        { description: '', quantity: 1, unitPrice: '' },
        { description: 'Printing', quantity: 1, unitPrice: '0.10' },
      ],
    })
    .assertRedirect()
  const [invoice] = await t.resolve(InvoiceRepository).all()
  expect(invoice).toMatchObject({ status: 'draft', number: null, total: 300_110n, currency: 'KES' })
  const lines = await t.resolve(InvoiceLineRepository).of(invoice?.id as string)
  expect(lines.map((l) => [l.description, l.quantity, l.unitPrice])).toEqual([
    ['Logo design', 2, 150_050n],
    ['Printing', 1, 10n],
  ])
})

test('from the island (JSON): a line without a price, or no line at all, is refused', async () => {
  await signIn()
  const customer = await CustomerFactory.create()
  await t
    .post('/invoices')
    .json({ customerId: customer.id, lines: [{ description: 'Logo design', quantity: 1 }] })
    .assertStatus(422)
    .assertInvalid({ 'lines.0.unitPrice': 'Enter a price' })
  await t.post('/invoices').json({ customerId: customer.id, lines: [] }).assertInvalid({ lines: 'at least one' })
})

test('sending numbers invoices 1, 2, 3… per year and mails the customer a signed link', async () => {
  await signIn()
  t.clock.travelTo('2027-03-01T09:00:00Z')
  const customer = await CustomerFactory.create({ name: 'Savannah Logistics', email: 'accounts@savannah.test' })
  const first = await InvoiceFactory.create({ customerId: customer.id })
  const second = await InvoiceFactory.create({ customerId: customer.id })

  await t.post(`/invoices/${first.id}/send`).form({}).assertRedirect()
  await t.post(`/invoices/${second.id}/send`).form({}).assertRedirect()
  expect((await t.resolve(InvoiceRepository).find(first.id))?.number).toBe('INV-2027-0001')
  expect(await t.resolve(InvoiceRepository).find(second.id)).toMatchObject({
    number: 'INV-2027-0002',
    issuedOn: '2027-03-01',
    dueOn: '2027-03-15',
    status: 'sent',
  })
  // sending again changes nothing: no new number, no second mail
  await t.post(`/invoices/${first.id}/send`).form({}).assertRedirect()
  expect((await t.resolve(InvoiceRepository).find(first.id))?.number).toBe('INV-2027-0001')
  expect(t.queue.dispatched.filter((j) => j.name === mailInvoice.name)).toHaveLength(2)

  t.queue.assertDispatched(mailInvoice, (p) => p.invoiceId === first.id)
  await t.runJob(mailInvoice, { invoiceId: first.id })
  t.mail.assertSent(invoiceSent, (m) => m.subject === 'Invoice INV-2027-0001')
})

test("the customer's signed link works without an account; an altered one does not", async () => {
  const customer = await CustomerFactory.create()
  const invoice = await InvoiceFactory.create({ customerId: customer.id, status: 'sent', number: 'INV-2027-0007' })
  const link = new URL(route(t.app, 'invoices.public', { id: invoice.id }, { signed: true }))
  await t
    .get(link.pathname + link.search)
    .assertOk()
    .assertSee('INV-2027-0007')
  await t.get(link.pathname).assertStatus(403)
})

test('the download is one HTML file, with no script', async () => {
  await signIn()
  const customer = await CustomerFactory.create()
  const invoice = await InvoiceFactory.create({ customerId: customer.id, status: 'sent', number: 'INV-2027-0003' })
  await t
    .get(`/invoices/${invoice.id}/download`)
    .assertOk()
    .assertHeader('content-disposition', 'attachment; filename="INV-2027-0003.html"')
    .assertSee('INV-2027-0003')
    .assertDontSee('<script')
})

test('an overdue invoice gets one reminder', async () => {
  t.clock.travelTo('2027-04-01T08:00:00Z')
  const customer = await CustomerFactory.create()
  await InvoiceFactory.create({ customerId: customer.id, status: 'sent', number: 'INV-2027-0004', dueOn: '2027-03-15' })
  await InvoiceFactory.create({ customerId: customer.id, status: 'sent', number: 'INV-2027-0005', dueOn: '2027-04-15' })

  await t.runJob(remindOverdue)
  await t.runJob(remindOverdue)
  t.mail.assertSent(invoiceOverdue, (m) => m.subject === 'Reminder: invoice INV-2027-0004 is overdue')
  expect(t.mail.sent).toHaveLength(1)
})
