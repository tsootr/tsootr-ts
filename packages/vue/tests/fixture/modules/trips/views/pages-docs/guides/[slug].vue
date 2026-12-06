<script lang="ts">
import { NotFoundError } from '@tsootr/core'
import { redirect } from '@tsootr/http'
import type { PageContext } from '@tsootr/vue'

export async function load({ params }: PageContext) {
  if (params.slug === 'missing') throw new NotFoundError('guide')
  if (params.slug === 'old') return redirect().to('/guides/new')
  return { title: `Guide ${params.slug}` }
}
</script>

<script setup lang="ts">
defineProps<{ slug: string; title: string }>()
</script>

<template>
  <article><h1>{{ title }}</h1><small>{{ slug }}</small></article>
</template>
