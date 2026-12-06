<script setup lang="ts">
// A server error a browser gets; the details are in the logs, never on the page
import Layout from '@/ui/layouts/default.vue'

defineProps<{ status: number }>()
</script>

<template>
  <Layout title="Something went wrong">
    <h1>{{ status }}</h1>
    <p>Something went wrong on our side. Try again in a moment.</p>
  </Layout>
</template>
