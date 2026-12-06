<script setup lang="ts">
// Any 4xx a browser gets (ui/errors/404.vue would take 404s alone)
import Layout from '@/ui/layouts/default.vue'

defineProps<{ status: number; title: string }>()
</script>

<template>
  <Layout :title="title">
    <h1>{{ status }}</h1>
    <p>{{ title }}</p>
    <a href="/">Back home</a>
  </Layout>
</template>
