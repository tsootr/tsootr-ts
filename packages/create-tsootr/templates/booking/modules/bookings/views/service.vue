<script setup lang="ts">
import { formatDuration, formatMoney, serialize, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import BookingForm from '../components/booking-form.vue'
import type { Service } from '../tables'

defineProps<{ service: Service; day: string; days: { first: string; last: string }; times: string[] }>()
// an island cannot read the request in the browser: the page passes what the form needs
const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout :title="service.name">
    <h1>{{ service.name }}</h1>
    <p>{{ formatDuration(service.minutes) }} · {{ formatMoney(service.price, service.currency) }}</p>
    <BookingForm
      :service="serialize(service)"
      :day="day"
      :days="days"
      :times="times"
      :csrf-token="csrfToken"
      :errors="errors"
      :old="old"
      hydrate="visible"
    />
  </Layout>
</template>
