<script setup lang="ts">
// An island (the page uses it with `hydrate`): the same form works without JavaScript, posting and reloading the page
import { route, useForm } from '@tsootr/vue'

const props = defineProps<{ csrfToken: string; errors: Record<string, string>; old: Record<string, unknown> }>()
const form = useForm({ title: String(props.old.title ?? ''), dueOn: String(props.old.dueOn ?? '') })
const error = (field: 'title' | 'dueOn') => form.errors[field] ?? props.errors[field]
</script>

<template>
  <form class="todo-form" :action="route('todos.add')" method="post" @submit.prevent="form.submit">
    <input type="hidden" name="_token" :value="csrfToken" />
    <label>
      What
      <input v-model="form.data.title" name="title" autocomplete="off" />
      <small v-if="error('title')" class="error">{{ error('title') }}</small>
    </label>
    <label>
      Due
      <input v-model="form.data.dueOn" name="dueOn" type="date" />
      <small v-if="error('dueOn')" class="error">{{ error('dueOn') }}</small>
    </label>
    <button type="submit" :disabled="form.processing">Add</button>
  </form>
</template>
