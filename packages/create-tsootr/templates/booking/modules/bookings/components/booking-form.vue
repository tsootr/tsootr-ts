<script setup lang="ts">
// An island: changing the day loads its free times without a reload. Without JavaScript, "Show times" reloads the
// page for that day, and the booking form posts as usual.
import type { Serialized } from '@tsootr/vue'
import { formatDate, http, route, useForm } from '@tsootr/vue'
import { ref } from 'vue'
import type { Service } from '../tables'

const props = defineProps<{
  service: Serialized<Service>
  day: string
  days: { first: string; last: string }
  times: string[]
  csrfToken: string
  errors: Record<string, string>
  old: Record<string, unknown>
}>()
const day = ref(props.day)
const times = ref(props.times)
const form = useForm({
  serviceId: props.service.id,
  startsAt: String(props.old.startsAt ?? ''),
  name: String(props.old.name ?? ''),
  phone: String(props.old.phone ?? ''),
  email: String(props.old.email ?? ''),
})
const error = (field: keyof typeof form.data) => form.errors[field] ?? props.errors[field]

async function load() {
  const { ok, data } = await http.get<{ times: string[] }>(route('bookings.times', { slug: props.service.slug }), {
    day: day.value,
  })
  times.value = ok ? data.times : []
  form.data.startsAt = ''
}
</script>

<template>
  <div class="booking-form">
    <form :action="route('bookings.service', { slug: service.slug })" method="get" @submit.prevent="load">
      <label>
        Day
        <input v-model="day" name="day" type="date" :min="days.first" :max="days.last" @change="load" />
      </label>
      <button type="submit">Show times</button>
    </form>
    <form :action="route('bookings.book')" method="post" @submit.prevent="form.submit">
      <input type="hidden" name="_token" :value="csrfToken" />
      <input type="hidden" name="serviceId" :value="service.id" />
      <fieldset class="times">
        <legend>Time</legend>
        <label v-for="time in times" :key="time">
          <input v-model="form.data.startsAt" type="radio" name="startsAt" :value="time" />
          <!-- in the app's time zone, in the browser too: the page data carries it -->
          {{ formatDate(time, { timeStyle: 'short' }) }}
        </label>
        <p v-if="!times.length">No free times on this day.</p>
        <small v-if="error('startsAt')" class="error">{{ error('startsAt') }}</small>
      </fieldset>
      <label>
        Your name
        <input v-model="form.data.name" name="name" autocomplete="name" />
        <small v-if="error('name')" class="error">{{ error('name') }}</small>
      </label>
      <label>
        Phone
        <input v-model="form.data.phone" name="phone" type="tel" autocomplete="tel" placeholder="0712 345 678" />
        <small v-if="error('phone')" class="error">{{ error('phone') }}</small>
      </label>
      <label>
        Email (for a reminder the day before)
        <input v-model="form.data.email" name="email" type="email" autocomplete="email" />
        <small v-if="error('email')" class="error">{{ error('email') }}</small>
      </label>
      <button type="submit" :disabled="form.processing || !form.data.startsAt">Book</button>
    </form>
  </div>
</template>
