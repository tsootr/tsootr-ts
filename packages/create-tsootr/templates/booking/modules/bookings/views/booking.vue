<script setup lang="ts">
import { formatDate, route, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Booking, Service } from '../tables'

defineProps<{ booking: Booking; service: Service }>()
const { csrfToken } = useRequest()
</script>

<template>
  <Layout :title="`Booking ${booking.ref}`">
    <h1>{{ service.name }}</h1>
    <p>
      {{ formatDate(booking.startsAt, { dateStyle: 'full', timeStyle: 'short' }) }} ·
      <span class="status" :data-status="booking.status">{{ booking.status }}</span>
    </p>
    <p>Reference <strong>{{ booking.ref }}</strong>, for {{ booking.name }}.</p>
    <form v-if="booking.status === 'confirmed'" :action="route('bookings.cancel', { ref: booking.ref })" method="post">
      <input type="hidden" name="_token" :value="csrfToken" />
      <button type="submit">Cancel this booking</button>
    </form>
  </Layout>
</template>
