<script setup lang="ts">
import { formatDate, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'
import TodoForm from '../components/todo-form.vue'
import type { Todo } from '../tables'

defineProps<{ todos: Todo[] }>()
// an island cannot read the request in the browser: the page passes what the form needs
const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout title="Todos">
    <h1>Todos</h1>
    <TodoForm :csrf-token="csrfToken" :errors="errors" :old="old" hydrate="visible" />
    <ul v-if="todos.length" class="todos">
      <li v-for="todo in todos" :key="todo.id" :class="{ done: todo.done }">
        <span>{{ todo.title }}</span>
        <time v-if="todo.dueOn">{{ formatDate(todo.dueOn) }}</time>
      </li>
    </ul>
    <p v-else class="empty">Nothing to do.</p>
  </Layout>
</template>
