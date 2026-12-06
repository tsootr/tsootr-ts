<script setup lang="ts">
import { route, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import type { Customer } from '../tables'

defineProps<{ customers: Customer[] }>()
const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout title="Customers">
    <h1>Customers</h1>
    <table v-if="customers.length" class="table">
      <tbody>
        <tr v-for="customer in customers" :key="customer.id">
          <td>{{ customer.name }}</td>
          <td>{{ customer.email }}</td>
          <td>{{ customer.phone }}</td>
        </tr>
      </tbody>
    </table>
    <h2>Add a customer</h2>
    <form class="stack" :action="route('customers.add')" method="post">
      <input type="hidden" name="_token" :value="csrfToken" />
      <label>
        Name
        <input name="name" :value="old.name" required />
        <small v-if="errors.name" class="error">{{ errors.name }}</small>
      </label>
      <label>
        Email
        <input name="email" type="email" :value="old.email" required />
        <small v-if="errors.email" class="error">{{ errors.email }}</small>
      </label>
      <label>
        Phone
        <input name="phone" type="tel" :value="old.phone" />
        <small v-if="errors.phone" class="error">{{ errors.phone }}</small>
      </label>
      <button type="submit">Add</button>
    </form>
  </Layout>
</template>
