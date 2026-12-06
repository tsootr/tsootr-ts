<script setup lang="ts">
import { Assets, route, useRequest } from '@tsootr/vue'

defineProps<{ title: string }>()
const { locale, flash, user, csrfToken } = useRequest()
</script>

<template>
  <html :lang="locale">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{{ title }} · {{title}}</title>
      <Assets entry="client" />
    </head>
    <body>
      <nav v-if="user" class="nav">
        <a :href="route('invoices.index')">Invoices</a>
        <a :href="route('customers.index')">Customers</a>
        <form :action="route('logout')" method="post">
          <input type="hidden" name="_token" :value="csrfToken" />
          <button type="submit">Sign out</button>
        </form>
      </nav>
      <main>
        <p v-for="(message, type) in flash" :key="type" class="flash" :data-type="type">{{ message }}</p>
        <slot />
      </main>
    </body>
  </html>
</template>
