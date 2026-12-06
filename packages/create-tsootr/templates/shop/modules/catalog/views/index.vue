<script setup lang="ts">
import { formatMoney, route } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Product } from '../tables'

defineProps<{ products: Product[] }>()
</script>

<template>
  <Layout title="Shop">
    <h1>Shop</h1>
    <ul class="products">
      <li v-for="product in products" :key="product.id">
        <a :href="route('products.show', { slug: product.slug })">{{ product.name }}</a>
        <span class="price">{{ formatMoney(product.price, product.currency) }}</span>
        <small v-if="!product.stock">Sold out</small>
      </li>
    </ul>
  </Layout>
</template>
