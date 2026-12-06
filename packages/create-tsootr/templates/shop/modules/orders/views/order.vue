<script setup lang="ts">
import { formatDate, formatMoney } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Order } from '../tables'

defineProps<{ order: Order }>()
</script>

<template>
  <Layout :title="`Order ${order.ref}`">
    <h1>Order {{ order.ref }}</h1>
    <p>{{ order.quantity }} × {{ order.productName }}: <strong>{{ formatMoney(order.total, order.currency) }}</strong></p>
    <p>Placed {{ formatDate(order.createdAt, 'long') }} · <span class="status" :data-status="order.status">{{ order.status }}</span></p>
    <p v-if="order.status === 'pending'">
      To pay, send the amount to our till with <strong>{{ order.ref }}</strong> as the reference. We hold your order
      for 24 hours.
    </p>
  </Layout>
</template>
