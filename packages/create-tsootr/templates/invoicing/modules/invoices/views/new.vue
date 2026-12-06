<script setup lang="ts">
import { route, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import LineItems from '../components/line-items.vue'

defineProps<{ customers: { id: string; name: string }[]; currency: string }>()
// an island cannot read the request in the browser: the page passes what the form needs
const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout title="New invoice">
    <h1>New invoice</h1>
    <LineItems
      v-if="customers.length"
      :customers="customers"
      :currency="currency"
      :csrf-token="csrfToken"
      :errors="errors"
      :old="old"
      hydrate="load"
    />
    <p v-else>First <a :href="route('customers.index')">add a customer</a>.</p>
  </Layout>
</template>
