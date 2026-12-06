<script setup lang="ts">
import Layout from '@/ui/layouts/default.vue'
import Counter from '../components/counter.vue'
</script>

<template>
  <Layout title="Static">
    <!-- the same component without hydrate: plain HTML, no JavaScript on the page -->
    <Counter :start="1" label="clicks" big="1" at="2027-05-14T08:00:00.000Z" />
  </Layout>
</template>
