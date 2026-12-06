<script setup lang="ts">
import Layout from '@/ui/layouts/default.vue'
import Counter from '../components/counter.vue'
</script>

<template>
  <Layout title="Island">
    <Counter :start="1" label="clicks" :big="9007199254740993n" :at="new Date('2027-05-14T08:00:00Z')" hydrate="visible" />
  </Layout>
</template>
