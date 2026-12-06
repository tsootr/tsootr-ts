<script setup lang="ts">
// An island: add and remove rows, with the totals as you type. Without JavaScript the form posts its three rows
// (`lines[0][description]`…) and the server drops the blank ones. The server computes the real amounts, exactly.
import { formatMoney, route, useForm } from '@tsootr/vue'
import { computed } from 'vue'

type Line = { description: string; quantity: number; unitPrice: string }

const props = defineProps<{
  customers: { id: string; name: string }[]
  currency: string
  csrfToken: string
  errors: Record<string, string>
  old: Record<string, unknown>
}>()
const blank = (): Line => ({ description: '', quantity: 1, unitPrice: '' })
// a plain form post comes back as { 0: {…}, 1: {…} }, JSON as a list
const oldLines = props.old.lines ? Object.values(props.old.lines as Record<string, Line>) : undefined
const form = useForm({
  customerId: String(props.old.customerId ?? props.customers[0]?.id ?? ''),
  dueOn: String(props.old.dueOn ?? ''),
  lines: oldLines ?? [blank(), blank(), blank()],
})
const digits = new Intl.NumberFormat('en', { style: 'currency', currency: props.currency }).resolvedOptions()
  .maximumFractionDigits as number
const minor = (price: string) => (/^\d+(\.\d+)?$/.test(price) ? BigInt(Math.round(Number(price) * 10 ** digits)) : 0n)
const lineTotal = (l: Line) => minor(String(l.unitPrice)) * BigInt(Number(l.quantity) || 0)
const total = computed(() => form.data.lines.reduce((sum, l) => sum + lineTotal(l), 0n))
const error = (field: string) => (form.errors as Record<string, string | undefined>)[field] ?? props.errors[field]
</script>

<template>
  <form class="line-items" :action="route('invoices.store')" method="post" @submit.prevent="form.submit">
    <input type="hidden" name="_token" :value="csrfToken" />
    <label>
      Customer
      <select v-model="form.data.customerId" name="customerId">
        <option v-for="c in customers" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
    </label>
    <label>
      Due (default: in 14 days)
      <input v-model="form.data.dueOn" name="dueOn" type="date" />
    </label>
    <table class="table">
      <thead>
        <tr><th>Description</th><th>Qty</th><th>Unit price ({{ currency }})</th><th>Total</th><th></th></tr>
      </thead>
      <tbody>
        <tr v-for="(line, i) in form.data.lines" :key="i">
          <td><input v-model="line.description" :name="`lines[${i}][description]`" /></td>
          <td><input v-model.number="line.quantity" :name="`lines[${i}][quantity]`" type="number" min="1" /></td>
          <td>
            <input v-model="line.unitPrice" :name="`lines[${i}][unitPrice]`" inputmode="decimal" />
            <small v-if="error(`lines.${i}.unitPrice`)" class="error">{{ error(`lines.${i}.unitPrice`) }}</small>
          </td>
          <td>{{ formatMoney(lineTotal(line), currency) }}</td>
          <td><button type="button" @click="form.data.lines.splice(i, 1)">Remove</button></td>
        </tr>
      </tbody>
    </table>
    <small v-if="error('lines')" class="error">{{ error('lines') }}</small>
    <p>
      <button type="button" @click="form.data.lines.push(blank())">Add a line</button>
      Total <strong>{{ formatMoney(total, currency) }}</strong>
    </p>
    <button type="submit" :disabled="form.processing">Save the draft</button>
  </form>
</template>
