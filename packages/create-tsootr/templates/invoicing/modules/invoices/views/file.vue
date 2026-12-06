<script setup lang="ts">
// The downloaded file: a whole document. `Views.standalone()` puts the app's styles inside it and leaves no script.

import { Assets } from '@tsootr/vue'
import type { Customer } from '@/modules/customers'
import InvoiceSheet from '../components/invoice-sheet.vue'
import type { Invoice, InvoiceLine } from '../tables'

defineProps<{ invoice: Invoice; lines: (InvoiceLine & { total: bigint })[]; customer: Customer }>()
</script>

<template>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>{{ invoice.number ?? 'Draft invoice' }}</title>
      <Assets entry="client" />
    </head>
    <body>
      <main><InvoiceSheet :invoice="invoice" :lines="lines" :customer="customer" /></main>
    </body>
  </html>
</template>
