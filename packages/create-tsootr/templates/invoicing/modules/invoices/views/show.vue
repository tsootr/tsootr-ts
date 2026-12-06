<script setup lang="ts">
import { route, useRequest } from '@tsootr/vue'
import type { Customer } from '@/modules/customers'
import Layout from '@/ui/layouts/default.vue'
import InvoiceSheet from '../components/invoice-sheet.vue'
import type { Invoice, InvoiceLine } from '../tables'

defineProps<{
  invoice: Invoice
  lines: (InvoiceLine & { total: bigint })[]
  customer: Customer
  link: string | null
}>()
const { csrfToken } = useRequest()
</script>

<template>
  <Layout :title="invoice.number ?? 'Draft invoice'">
    <InvoiceSheet :invoice="invoice" :lines="lines" :customer="customer" />
    <p class="actions">
      <span class="status" :data-status="invoice.status">{{ invoice.status }}</span>
      <a :href="route('invoices.download', { id: invoice.id })">Download</a>
    </p>
    <form v-if="invoice.status === 'draft'" :action="route('invoices.send', { id: invoice.id })" method="post">
      <input type="hidden" name="_token" :value="csrfToken" />
      <button type="submit">Number it and mail it to {{ customer.email }}</button>
    </form>
    <form v-if="invoice.status === 'sent'" :action="route('invoices.paid', { id: invoice.id })" method="post">
      <input type="hidden" name="_token" :value="csrfToken" />
      <button type="submit">Mark as paid</button>
    </form>
    <p v-if="link">The customer's link: <input :value="link" readonly /></p>
  </Layout>
</template>
