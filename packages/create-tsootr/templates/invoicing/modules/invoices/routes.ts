import { auth } from '@tsootr/auth'
import { routes } from '@tsootr/http'
import { signed } from '@tsootr/http/middleware'
import {
  createInvoice,
  downloadInvoice,
  listInvoices,
  markPaid,
  publicInvoice,
  sendInvoice,
  showInvoice,
  storeInvoice,
} from './handlers'

/** The invoice pages, in the `web` group, for signed-in users only. */
const pages = routes(
  '/',
  (r) => {
    r.get('/', listInvoices).name('invoices.index')
    r.get('/invoices/new', createInvoice).name('invoices.create')
    r.post('/invoices', storeInvoice).name('invoices.store')
    r.get('/invoices/:id', showInvoice).name('invoices.show')
    r.post('/invoices/:id/send', sendInvoice).name('invoices.send')
    r.post('/invoices/:id/paid', markPaid).name('invoices.paid')
    r.get('/invoices/:id/download', downloadInvoice).name('invoices.download')
  },
  { middleware: [auth()] },
)

/** The customer's view of an invoice: no account, a signed link from the invoice mail instead. */
const forCustomers = routes('/i', (r) => r.get('/:id', publicInvoice).name('invoices.public').middleware(signed()))

export default [pages, forCustomers]
