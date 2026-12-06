<script setup lang="ts">
import { Menu, Toggle as Switch } from '@acme/ui'
import Layout from '@/ui/layouts/default.vue'
</script>

<template>
  <Layout title="Package components">
    <Menu><a href="/a">A</a></Menu>
    <Switch :on="true" hydrate="load" />
  </Layout>
</template>
