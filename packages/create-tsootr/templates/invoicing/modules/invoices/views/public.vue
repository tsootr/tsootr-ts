<script setup lang="ts">
import type { Customer } from '@/modules/customers'
import Layout from '@/ui/layouts/default.vue'
import InvoiceSheet from '../components/invoice-sheet.vue'
import type { Invoice, InvoiceLine } from '../tables'

defineProps<{ invoice: Invoice; lines: (InvoiceLine & { total: bigint })[]; customer: Customer }>()
</script>

<template>
  <Layout :title="invoice.number ?? 'Invoice'">
    <InvoiceSheet :invoice="invoice" :lines="lines" :customer="customer" />
    <p v-if="invoice.status === 'paid'" class="status" data-status="paid">Paid. Thank you!</p>
  </Layout>
</template>
