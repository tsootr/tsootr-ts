<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{ on: boolean }>()
const state = ref(props.on)
</script>

<template>
  <button class="toggle" type="button" :aria-pressed="state" @click="state = !state">{{ state ? 'on' : 'off' }}</button>
</template>

<style scoped>
.toggle { border-radius: 999px; }
</style>
