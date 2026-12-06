<script setup lang="ts">
import { Assets } from '@tsootr/vue'

defineProps<{ title: string }>()
</script>

<template>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>{{ title }}</title>
      <Assets entry="client" />
    </head>
    <body>
      <slot />
    </body>
  </html>
</template>
