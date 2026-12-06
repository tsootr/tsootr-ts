import { accounts } from './accounts'
import { customers } from './customers'
import { invoices } from './invoices'

/** The app's modules, in order. `tsootr make:module <name>` adds new ones here (RFC 0002: listed, never discovered). */
export const modules = [accounts, customers, invoices]
