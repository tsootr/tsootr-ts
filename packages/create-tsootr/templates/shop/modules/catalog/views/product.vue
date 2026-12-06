<script setup lang="ts">
import { formatMoney, serialize, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import OrderForm from '../components/order-form.vue'
import type { Product } from '../tables'

defineProps<{ product: Product }>()
// an island cannot read the request in the browser: the page passes what the form needs
const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout :title="product.name">
    <h1>{{ product.name }}</h1>
    <p class="price">{{ formatMoney(product.price, product.currency) }}</p>
    <p>{{ product.description }}</p>
    <OrderForm
      v-if="product.stock"
      :product="serialize(product)"
      :csrf-token="csrfToken"
      :errors="errors"
      :old="old"
      hydrate="visible"
    />
    <p v-else>Sold out.</p>
  </Layout>
</template>
