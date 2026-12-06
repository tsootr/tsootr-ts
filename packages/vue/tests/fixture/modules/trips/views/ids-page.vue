<script setup lang="ts">
import { provide, useId } from 'vue'
import WithId from '../components/with-id.vue'

provide('page-value', 'from the page')
const own = useId()
</script>

<template>
  <main :data-own="own">
    <WithId label="Static" />
    <WithId label="Island" hydrate="load" />
  </main>
</template>
