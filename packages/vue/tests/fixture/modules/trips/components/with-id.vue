<script setup lang="ts">
import { inject, useId } from 'vue'

defineProps<{ label: string }>()
const id = useId()
// provided by the page: an island is its own app in the browser, so it must not see it on the server either
const fromPage = inject('page-value', 'none')
</script>

<template>
  <p class="with-id"><label :for="id">{{ label }}</label><input :id="id" :data-from-page="fromPage" /></p>
</template>
