import type { ModuleDefinition } from '@tsootr/core'
import { invoices } from './invoices'

/** The app's modules, in order (RFC 0002: listed, never discovered). `tsootr make:module` keeps this list. */
export const modules: ModuleDefinition[] = [invoices]
