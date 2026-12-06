<script setup lang="ts">
import { useRuntime } from '@tsootr/vue'

// works in a server view, with slot content: the package's runtime script adds the behaviour
useRuntime('@acme/ui')
</script>

<template>
  <div class="menu" data-acme-menu><slot /></div>
</template>
