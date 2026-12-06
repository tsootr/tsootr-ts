<script setup lang="ts">
// views.island_markup: an island with props of every serialized kind (RFC 0012 §4)
import { ref } from 'vue'

// the page passes a bigint and a Date; the island receives them as strings
const props = defineProps<{ start: number; label: string; big: bigint | string; at: Date | string }>()
const count = ref(props.start)
</script>

<template>
  <button type="button" class="counter" @click="count++">{{ label }} {{ count }}</button>
</template>
