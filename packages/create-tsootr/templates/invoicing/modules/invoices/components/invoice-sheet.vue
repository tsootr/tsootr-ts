<script setup lang="ts">
// The invoice itself, as the team, the customer and the downloaded file see it. Rendered on the server only.

import { formatDate, formatMoney } from '@tsootr/vue'
import type { Customer } from '@/modules/customers'
import type { Invoice, InvoiceLine } from '../tables'

defineProps<{ invoice: Invoice; lines: (InvoiceLine & { total: bigint })[]; customer: Customer }>()
</script>

<template>
  <article class="invoice">
    <header>
      <h1>{{ invoice.number ?? 'Draft invoice' }}</h1>
      <p>
        <strong>{{ customer.name }}</strong><br />{{ customer.email }}
      </p>
      <p v-if="invoice.issuedOn">Issued {{ formatDate(invoice.issuedOn, 'long') }}</p>
      <p v-if="invoice.dueOn">Due {{ formatDate(invoice.dueOn, 'long') }}</p>
    </header>
    <table class="table">
      <thead>
        <tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Total</th></tr>
      </thead>
      <tbody>
        <tr v-for="line in lines" :key="line.id">
          <td>{{ line.description }}</td>
          <td>{{ line.quantity }}</td>
          <td>{{ formatMoney(line.unitPrice, invoice.currency) }}</td>
          <td>{{ formatMoney(line.total, invoice.currency) }}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr><th colspan="3">Total</th><th>{{ formatMoney(invoice.total, invoice.currency) }}</th></tr>
      </tfoot>
    </table>
  </article>
</template>
