<script setup lang="ts">
import { formatDuration, formatMoney, route } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Service } from '../tables'

defineProps<{ services: Service[] }>()
</script>

<template>
  <Layout title="Book an appointment">
    <h1>Book an appointment</h1>
    <ul class="services">
      <li v-for="service in services" :key="service.id">
        <a :href="route('bookings.service', { slug: service.slug })">{{ service.name }}</a>
        <span>{{ formatDuration(service.minutes) }} · {{ formatMoney(service.price, service.currency) }}</span>
      </li>
    </ul>
  </Layout>
</template>
