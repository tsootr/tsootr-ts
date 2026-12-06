<script setup lang="ts">
// An island: the total follows the quantity as you type. Without JavaScript the form still posts, and the
// orders module answers either way (it is reached by its route name only).
import type { Serialized } from '@tsootr/vue'
import { formatMoney, route, useForm } from '@tsootr/vue'
import { computed } from 'vue'
import type { Product } from '../tables'

const props = defineProps<{
  product: Serialized<Product>
  csrfToken: string
  errors: Record<string, string>
  old: Record<string, unknown>
}>()
const form = useForm({
  productId: props.product.id,
  quantity: Number(props.old.quantity ?? 1),
  name: String(props.old.name ?? ''),
  phone: String(props.old.phone ?? ''),
  email: String(props.old.email ?? ''),
})
const total = computed(() =>
  formatMoney(BigInt(props.product.price) * BigInt(form.data.quantity || 0), props.product.currency),
)
const error = (field: keyof typeof form.data) => form.errors[field] ?? props.errors[field]
</script>

<template>
  <form class="order-form" :action="route('orders.place')" method="post" @submit.prevent="form.submit">
    <input type="hidden" name="_token" :value="csrfToken" />
    <input type="hidden" name="productId" :value="product.id" />
    <label>
      Quantity
      <input v-model.number="form.data.quantity" name="quantity" type="number" min="1" :max="product.stock" />
      <small v-if="error('quantity')" class="error">{{ error('quantity') }}</small>
    </label>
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
      Email (for the receipt)
      <input v-model="form.data.email" name="email" type="email" autocomplete="email" />
      <small v-if="error('email')" class="error">{{ error('email') }}</small>
    </label>
    <button type="submit" :disabled="form.processing">Order · {{ total }}</button>
  </form>
</template>
