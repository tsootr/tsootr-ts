<script setup lang="ts">
import Toggle from '../toggle.vue'
</script>

<template>
  <section class="panel"><Toggle :on="false" hydrate="idle" /></section>
</template>
