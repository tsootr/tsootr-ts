<script setup lang="ts">
import { Assets, useRequest } from '@tsootr/vue'

defineProps<{ title: string }>()
const { locale, flash } = useRequest()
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
      <main>
        <p v-for="(message, type) in flash" :key="type" class="flash" :data-type="type">{{ message }}</p>
        <slot />
      </main>
    </body>
  </html>
</template>
