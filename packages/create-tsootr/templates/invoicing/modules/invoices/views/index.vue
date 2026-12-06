<script setup lang="ts">
import { formatDate, formatMoney, route } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Invoice } from '../tables'

defineProps<{ invoices: (Invoice & { customer?: string })[] }>()
</script>

<template>
  <Layout title="Invoices">
    <h1>Invoices</h1>
    <p><a :href="route('invoices.create')">New invoice</a></p>
    <table v-if="invoices.length" class="table">
      <tbody>
        <tr v-for="invoice in invoices" :key="invoice.id">
          <td>
            <a :href="route('invoices.show', { id: invoice.id })">{{ invoice.number ?? 'Draft' }}</a>
          </td>
          <td>{{ invoice.customer }}</td>
          <td>{{ formatMoney(invoice.total, invoice.currency) }}</td>
          <td><span class="status" :data-status="invoice.status">{{ invoice.status }}</span></td>
          <td>{{ invoice.dueOn ? formatDate(invoice.dueOn) : '' }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else>No invoices yet.</p>
  </Layout>
</template>
